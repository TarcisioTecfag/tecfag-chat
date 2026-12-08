import { sql } from "drizzle-orm";
import { pgTable, text, timestamp, integer, real, boolean, jsonb, numeric, index, uniqueIndex, primaryKey } from "drizzle-orm/pg-core";
import type { FlowSettings } from "../lib/rd-marketing/mapping";
import type { RdTestContact, RdOutboundScope } from "../lib/rd-marketing/sync-types";

// ─── 1. TENANTS (Empresas: Valem, Tecfag) ──────────────────────────────────
export const tenants = pgTable("tenants", {
  id: text("id").primaryKey(), // 'valem' | 'tecfag'
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  connectionType: text("connection_type").notNull(), // 'meta' | 'baileys'
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const webhookSubscriptions = pgTable("webhook_subscriptions", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  events: jsonb("events").$type<string[]>().notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({ tenantIdx: index("idx_webhook_subscriptions_tenant").on(t.tenantId) }));

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  subscriptionId: text("subscription_id").notNull(),
  eventId: text("event_id").notNull(),
  eventType: text("event_type").notNull(),
  targetUrl: text("target_url").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status").default("pending").notNull(), // 'pending' | 'retrying' | 'delivered' | 'failed'
  attempts: integer("attempts").default(0).notNull(),
  maxAttempts: integer("max_attempts").default(6).notNull(),
  lastStatusCode: integer("last_status_code"),
  lastError: text("last_error"),
  lastResponseBody: text("last_response_body"),
  nextRetryAt: timestamp("next_retry_at"),
  deliveredAt: timestamp("delivered_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  subEventUniq: uniqueIndex("idx_webhook_deliveries_sub_event_uniq").on(t.tenantId, t.subscriptionId, t.eventId),
  statusRetryIdx: index("idx_webhook_deliveries_status_retry").on(t.status, t.nextRetryAt),
  tenantCreatedIdx: index("idx_webhook_deliveries_tenant_created").on(t.tenantId, t.createdAt),
}));

export const mcpIdempotencyRecords = pgTable("mcp_idempotency_records", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  toolName: text("tool_name").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  requestHash: text("request_hash"),
  responseJson: jsonb("response_json").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  expiresAt: timestamp("expires_at").notNull(),
}, (t) => ({
  tenantToolKeyUniq: uniqueIndex("idx_mcp_idempotency_tenant_tool_key_uniq").on(t.tenantId, t.toolName, t.idempotencyKey),
  expiresIdx: index("idx_mcp_idempotency_expires_at").on(t.expiresAt),
}));

export const mcpAuditLogs = pgTable("mcp_audit_logs", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  keyId: text("key_id").default("primary").notNull(),
  keyLabel: text("key_label").default("Link Principal").notNull(),
  toolName: text("tool_name").notNull(),
  toolLabel: text("tool_label").notNull(),
  argumentsSummary: text("arguments_summary").default("").notNull(),
  argumentsRaw: jsonb("arguments_raw").$type<Record<string, unknown>>().default({}).notNull(),
  resultSummary: text("result_summary").default("").notNull(),
  status: text("status").default("success").notNull(), // 'success' | 'error'
  latencyMs: integer("latency_ms").default(0).notNull(),
  eventType: text("event_type").default("query").notNull(), // 'query' | 'action' | 'connection' | 'config_change'
  transport: text("transport"),
  clientName: text("client_name"),
  clientIp: text("client_ip"),
  responseBytes: integer("response_bytes"),
  responsePreview: text("response_preview"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  tenantCreatedIdx: index("idx_mcp_audit_logs_tenant_created").on(t.tenantId, t.createdAt),
  tenantKeyCreatedIdx: index("idx_mcp_audit_logs_tenant_key_created").on(t.tenantId, t.keyId, t.createdAt),
}));

// ─── 2. CONFIGURAÇÕES DE CANAL (Credenciais / Conexão) ──────────────────────
export const channelConfigs = pgTable("channel_configs", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  
  // Controle central de provedor ativo e versão de conexão
  activeProvider: text("active_provider").default("baileys").notNull(), // 'baileys' | 'meta'
  connectionStatus: text("connection_status").default("disconnected").notNull(), // 'disconnected' | 'connecting' | 'connected' | 'error'
  connectionVersion: integer("connection_version").default(1).notNull(),
  lastError: text("last_error"),

  // Configurações exclusivas da API Meta (Tec Chat)
  metaBusinessAccountId: text("meta_business_account_id"),
  metaPhoneNumberId: text("meta_phone_number_id"),
  metaAccessToken: text("meta_access_token"),
  metaVerifyToken: text("meta_verify_token"),
  metaAppSecret: text("meta_app_secret"), // Segredo da aplicação Meta para validar assinatura HMAC SHA-256 do webhook
  metaWebhookLastSeenAt: timestamp("meta_webhook_last_seen_at"),
  metaTemplatesRestrictByStage: boolean("meta_templates_restrict_by_stage").default(false).notNull(),

  // Configurações exclusivas do Baileys (Valem Chat)
  baileysSessionStatus: text("baileys_session_status").default("disconnected"), // 'disconnected' | 'qr_ready' | 'connected'
  baileysPairedPhone: text("baileys_paired_phone"),
  baileysAuthKeys: jsonb("baileys_auth_keys"), // Guarda o JSON de autenticação gerado pelo Baileys
  
  // Configurações de Relatórios Automáticos
  reportDailyWhatsapp: boolean("report_daily_whatsapp").default(false).notNull(),
  reportDailyEmail: boolean("report_daily_email").default(false).notNull(),
  reportWeeklyWhatsapp: boolean("report_weekly_whatsapp").default(false).notNull(),
  reportWeeklyEmail: boolean("report_weekly_email").default(false).notNull(),
  reportWhatsappNumbers: text("report_whatsapp_numbers"),
  reportEmailAddresses: text("report_email_addresses"),
  // Aprovação obrigatória antes do envio: se true, o cron apenas gera o rascunho
  // e aguarda aprovação manual do operador para disparar.
  reportRequiresApproval: boolean("report_requires_approval").default(false).notNull(),

  // Configurações de E-mail SMTP
  smtpHost: text("smtp_host"),
  smtpPort: integer("smtp_port"),
  smtpUser: text("smtp_user"),
  smtpPass: text("smtp_pass"),
  smtpFrom: text("smtp_from"),

  // Integração RD Station CRM (OAuth2 com refresh token rotativo)
  rdCrmClientId: text("rd_crm_client_id"),
  rdCrmClientSecret: text("rd_crm_client_secret"),
  rdCrmAccessToken: text("rd_crm_access_token"),
  rdCrmRefreshToken: text("rd_crm_refresh_token"),
  rdCrmTokenExpiresAt: text("rd_crm_token_expires_at"), // timestamp ms como string
  rdCrmSourceOfTruth: text("rd_crm_source_of_truth").default("rd_primary").notNull(), // 'rd_primary' | 'local_primary'
  rdCrmSyncPolicy: text("rd_crm_sync_policy").default("manual").notNull(), // 'manual' | 'import_only' | 'bidirectional'
  rdCrmLastSyncAt: timestamp("rd_crm_last_sync_at"),
  rdCrmLastReport: jsonb("rd_crm_last_report").default({}).notNull(),

  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// RD Marketing: URLs independentes por fluxo; tokenHash autentica o webhook e tokenEncrypted permite exibir a URL no painel admin.
export const rdMarketingFlows = pgTable("rd_marketing_flows", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  tokenEncrypted: text("token_encrypted"),
  settings: jsonb("settings").$type<FlowSettings>().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({ tenantIdx: index("idx_rd_marketing_flows_tenant").on(table.tenantId) }));

// Conexão de leitura da API Marketing, independente dos webhooks e do RD CRM.
export const rdMarketingConnections = pgTable("rd_marketing_connections", {
  tenantId: text("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "cascade" }),
  clientId: text("client_id").notNull(),
  clientSecretEncrypted: text("client_secret_encrypted").notNull(),
  accessTokenEncrypted: text("access_token_encrypted"),
  refreshTokenEncrypted: text("refresh_token_encrypted"),
  tokenExpiresAt: timestamp("token_expires_at"),
  version: text("version").notNull(),
  connectedAt: timestamp("connected_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const rdMarketingOAuthStates = pgTable("rd_marketing_oauth_states", {
  stateHash: text("state_hash").primaryKey(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  operatorId: text("operator_id").notNull(),
  sessionHash: text("session_hash").notNull(),
  connectionVersion: text("connection_version").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({ tenantExpiryIdx: index("idx_rd_marketing_oauth_states_tenant_expiry").on(table.tenantId, table.expiresAt) }));

export const rdMarketingReceipts = pgTable("rd_marketing_receipts", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  flowId: text("flow_id").references(() => rdMarketingFlows.id, { onDelete: "cascade" }).notNull(),
  identityHash: text("identity_hash").notNull(),
  dealId: text("deal_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({ identityUnique: uniqueIndex("idx_rd_marketing_receipt_identity").on(table.tenantId, table.flowId, table.identityHash) }));

export const rdMarketingJourneyLinks = pgTable("rd_marketing_journey_links", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  contactId: text("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  connectionVersion: text("connection_version").notNull(),
  rdUuid: text("rd_uuid").notNull(),
  snapshotId: text("snapshot_id").notNull(),
  syncedAt: timestamp("synced_at").defaultNow().notNull(),
}, table => ({
  contactUnique: uniqueIndex("idx_rd_journey_contact").on(table.tenantId, table.contactId),
  uuidUnique: uniqueIndex("idx_rd_journey_uuid").on(table.tenantId, table.connectionVersion, table.rdUuid),
}));

export const rdMarketingJourneyPages = pgTable("rd_marketing_journey_pages", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  linkId: text("link_id").notNull().references(() => rdMarketingJourneyLinks.id, { onDelete: "cascade" }),
  snapshotId: text("snapshot_id").notNull(),
  eventType: text("event_type").notNull(),
  page: integer("page").notNull(),
  data: jsonb("data").$type<import("../lib/rd-marketing/api-types").RdEventPage>().notNull(),
  syncedAt: timestamp("synced_at").defaultNow().notNull(),
}, table => ({
  pageUnique: uniqueIndex("idx_rd_journey_page").on(table.tenantId, table.linkId, table.snapshotId, table.eventType, table.page),
}));

export const rdMarketingSyncSettings = pgTable("rd_marketing_sync_settings", {
  tenantId: text("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "cascade" }),
  connectionVersion: text("connection_version"),
  outboundEnabled: boolean("outbound_enabled").default(false).notNull(),
  outboundScope: text("outbound_scope").$type<RdOutboundScope>().default("test").notNull(),
  testContact: jsonb("test_contact").$type<RdTestContact | null>(),
  currency: text("currency").default("BRL").notNull(),
  activityEnabled: boolean("activity_enabled").default(false).notNull(),
  publicBaseUrl: text("public_base_url"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const rdMarketingJourneyEndpoints = pgTable("rd_marketing_journey_endpoints", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  connectionVersion: text("connection_version").notNull(),
  kind: text("kind").notNull(),
  label: text("label").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  tokenEncrypted: text("token_encrypted").notNull(),
  enabled: boolean("enabled").default(true).notNull(),
  remoteId: text("remote_id"),
  registrationStatus: text("registration_status").default("local").notNull(),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, table => ({ tenantIdx: index("idx_rd_journey_endpoints_tenant").on(table.tenantId) }));

export const rdMarketingJourneyNotifications = pgTable("rd_marketing_journey_notifications", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  connectionVersion: text("connection_version").notNull(),
  endpointId: text("endpoint_id").references(() => rdMarketingJourneyEndpoints.id, { onDelete: "set null" }),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  rdUuid: text("rd_uuid"),
  email: text("email"),
  phone: text("phone"),
  eventType: text("event_type").notNull(),
  eventKey: text("event_key").notNull(),
  identifier: text("identifier"),
  occurredAt: timestamp("occurred_at"),
  data: jsonb("data").$type<import("../lib/rd-marketing/sync-types").RdNotificationData>().notNull(),
  receivedAt: timestamp("received_at").defaultNow().notNull(),
}, table => ({
  identityIdx: uniqueIndex("idx_rd_journey_notification_identity").on(table.tenantId, table.connectionVersion, table.eventKey),
  contactIdx: index("idx_rd_journey_notification_contact").on(table.tenantId, table.connectionVersion, table.rdUuid),
}));

export const rdMarketingCommercialOutbox = pgTable("rd_marketing_commercial_outbox", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  connectionVersion: text("connection_version").notNull(),
  dealId: text("deal_id").notNull(),
  contactId: text("contact_id"),
  parentId: text("parent_id"),
  dealVersion: integer("deal_version").notNull(),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
  status: text("status").default("pending").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  nextRetryAt: timestamp("next_retry_at").defaultNow().notNull(),
  leaseToken: text("lease_token"),
  leaseUntil: timestamp("lease_until"),
  externalEventId: text("external_event_id"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  sentAt: timestamp("sent_at"),
}, table => ({
  transitionIdx: uniqueIndex("idx_rd_commercial_transition").on(table.tenantId, table.dealId, table.dealVersion, table.eventType),
  pendingIdx: index("idx_rd_commercial_pending").on(table.tenantId, table.status, table.nextRetryAt),
}));

export const rdMarketingLogs = pgTable("rd_marketing_logs", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  flowId: text("flow_id").references(() => rdMarketingFlows.id, { onDelete: "cascade" }).notNull(),
  status: text("status").notNull(),
  dealId: text("deal_id"),
  message: text("message").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({ tenantDateIdx: index("idx_rd_marketing_logs_tenant_date").on(table.tenantId, table.createdAt) }));

// ACK do webhook só é emitido depois de preservar payload e configuração.
export const rdMarketingEvents = pgTable(
  "rd_marketing_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    flowId: text("flow_id").notNull(),
    payload: jsonb("payload").notNull(),
    settings: jsonb("settings").$type<FlowSettings>().notNull(),
    status: text("status").default("pending").notNull(),
    outcomes: jsonb("outcomes")
      .$type<Array<{ index: number; status: string; dealId?: string | null; error?: string }>>()
      .default([])
      .notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextRetryAt: timestamp("next_retry_at").defaultNow().notNull(),
    leaseToken: text("lease_token"),
    leaseUntil: timestamp("lease_until"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    dueIdx: index("idx_rd_marketing_events_due").on(
      table.tenantId,
      table.status,
      table.nextRetryAt,
    ),
  }),
);

// Fila durável de templates WhatsApp agendados com atraso condicional nos fluxos RD Marketing.
export const rdMarketingScheduledTemplates = pgTable(
  "rd_marketing_scheduled_templates",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    flowId: text("flow_id")
      .references(() => rdMarketingFlows.id, { onDelete: "cascade" })
      .notNull(),
    dealId: text("deal_id").notNull(),
    contactId: text("contact_id")
      .references(() => contacts.id, { onDelete: "cascade" })
      .notNull(),
    whatsappTemplateId: text("whatsapp_template_id").notNull(),
    clientName: text("client_name"),
    companyName: text("company_name"),
    document: text("document"),
    delayMinutes: integer("delay_minutes").default(5).notNull(),
    status: text("status").default("pending").notNull(), // 'pending' | 'processing' | 'sent' | 'cancelled' | 'failed'
    scheduledFor: timestamp("scheduled_for").notNull(),
    triggeredAt: timestamp("triggered_at").defaultNow().notNull(),
    processedAt: timestamp("processed_at"),
    cancelReason: text("cancel_reason"),
    leaseToken: text("lease_token"),
    leaseUntil: timestamp("lease_until"),
    attempts: integer("attempts").default(0).notNull(),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    dueIdx: index("idx_rd_sched_tpl_due").on(table.tenantId, table.status, table.scheduledFor),
    contactStatusIdx: index("idx_rd_sched_tpl_contact_status").on(
      table.tenantId,
      table.contactId,
      table.status,
    ),
  }),
);

// ─── 2.5. GRUPOS DE ACESSO (RBAC) ───────────────────────────────────────────
export const accessGroups = pgTable("access_groups", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  allowedTenants: jsonb("allowed_tenants").$type<string[]>().default([]).notNull(),
  allowedChannels: jsonb("allowed_channels").$type<string[]>().default([]).notNull(),
  canCreateUser: boolean("can_create_user").default(true).notNull(),
  canResetPassword: boolean("can_reset_password").default(true).notNull(),
  canEditProfile: boolean("can_edit_profile").default(true).notNull(),
  // ── Permissões de Atendimento (RBAC) ────────────────────────────────────────
  canCaptureChat: boolean("can_capture_chat").default(false).notNull(),
  canTransferChat: boolean("can_transfer_chat").default(false).notNull(),
  canFinishChat: boolean("can_finish_chat").default(false).notNull(),
  canViewAllChats: boolean("can_view_all_chats").default(false).notNull(),
  canOverrideChat: boolean("can_override_chat").default(false).notNull(),
  permissions: jsonb("permissions").$type<any>().default({}).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Autorizações entre empresas são globais; permissões de trabalho continuam em access_groups.
export const platformAccessGroups = pgTable("platform_access_groups", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  allowedTenants: jsonb("allowed_tenants").$type<string[]>().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const platformAccessManagers = pgTable("platform_access_managers", {
  email: text("email").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const platformAccounts = pgTable("platform_accounts", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  homeTenantId: text("home_tenant_id").references(() => tenants.id).notNull(),
  groupId: text("group_id").references(() => platformAccessGroups.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 2.6. SETORES (Sectors) ─────────────────────────────────────────────────
export const sectors = pgTable("sectors", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  operatorIds: jsonb("operator_ids").$type<string[]>().default([]).notNull(),
  managerIds: jsonb("manager_ids").$type<string[]>().default([]).notNull(),
  pipelineIds: jsonb("pipeline_ids").$type<string[]>().default([]).notNull(),
  reportProfile: text("report_profile").default("comercial").notNull(), // 'comercial' | 'pos_venda' | 'financeiro' | 'geral'
  copilotWelcomeMessage: text("copilot_welcome_message"),
  copilotSuggestions: jsonb("copilot_suggestions").$type<string[]>().default([]),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 3. OPERADORES / USUÁRIOS ──────────────────────────────────────────────
export const operators = pgTable("operators", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  accountId: text("account_id").references(() => platformAccounts.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  email: text("email").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").default("agent").notNull(), // 'admin' | 'agent'
  avatar: text("avatar"), // Foto de perfil em Base64 compactada
  status: text("status").default("disponivel").notNull(), // 'disponivel' | 'ocupado' | 'ausente'
  groupId: text("group_id").references(() => accessGroups.id, { onDelete: "set null" }), // Referência para grupo de acesso/RBAC
  isOnline: boolean("is_online").default(true).notNull(),
  lastSeenAt: timestamp("last_seen_at"),
  usageDate: text("usage_date"), // 'YYYY-MM-DD' no fuso America/Sao_Paulo
  usageSecondsToday: integer("usage_seconds_today").default(0).notNull(),
  mustChangePassword: boolean("must_change_password").default(false).notNull(),
  restrictGestaoToManagedSectors: boolean("restrict_gestao_to_managed_sectors").default(false).notNull(),
  seenFeatureAnnouncements: jsonb("seen_feature_announcements")
    .$type<Record<string, string>>()
    .default({})
    .notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  accountTenantUnique: uniqueIndex("idx_operators_account_tenant_unique").on(table.accountId, table.tenantId).where(sql`account_id IS NOT NULL`),
}));

// ─── 3.5. SESSÕES DE AUTENTICAÇÃO DO SERVIDOR (HttpOnly Cookie Sessions) ──────
export const authSessions = pgTable("auth_sessions", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "cascade" }).notNull(),
  tokenHash: text("token_hash").notNull().unique(), // sha256 do token do cookie
  expiresAt: timestamp("expires_at").notNull(),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 3.5. CRM CONTAS (Clientes PF / PJ) ───────────────────────────────────
export const crmAccounts = pgTable("crm_accounts", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  type: text("type").notNull(), // 'person' | 'company'
  name: text("name").notNull(),
  tradeName: text("trade_name"),
  segment: text("segment"),
  documentType: text("document_type"), // 'cpf' | 'cnpj' | 'foreign' | 'other'
  document: text("document"), // Dígitos normalizados (sem pontuação)
  email: text("email"),
  phone: text("phone"),
  website: text("website"),
  address: jsonb("address").default({}).notNull(),
  customFields: jsonb("custom_fields").default({}).notNull(),
  notes: text("notes"),
  rdOrganizationId: text("rd_organization_id"),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantNameIdx: index("idx_crm_accounts_tenant_name").on(table.tenantId, table.name),
  tenantDocIdx: uniqueIndex("idx_crm_accounts_tenant_doc_uniq").on(table.tenantId, table.document).where(sql`document IS NOT NULL AND document != ''`),
}));

// ─── 4. CONTATOS (Base de Clientes) ─────────────────────────────────────────
export const contacts = pgTable("contacts", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  // Cliente principal atual do contato (1:N: uma conta compradora possui múltiplos contatos)
  accountId: text("account_id").references(() => crmAccounts.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  phone: text("phone"),
  // JID completo do WhatsApp (ex: '5514981468232@s.whatsapp.net').
  // Usado para envio confiável — evita reconstrução frágil a partir do telefone.
  whatsappJid: text("whatsapp_jid"),
  // Identidade da Meta Cloud API. O username é apenas apresentação; o BSUID identifica o destinatário.
  whatsappUserId: text("whatsapp_user_id"),
  whatsappUsername: text("whatsapp_username"),
  email: text("email"),
  cnpj: text("cnpj"),
  cpf: text("cpf"),
  avatar: text("avatar"), // URL da foto de perfil do contato
  tags: jsonb("tags").$type<string[]>().default([]).notNull(),
  mainChannel: text("main_channel").notNull(), // 'whatsapp' | 'instagram' | 'messenger'
  walletOperatorId: text("wallet_operator_id").references(() => operators.id, { onDelete: "set null" }),
  responsibleName: text("responsible_name").default("Na Fila").notNull(),
  rdCrmDealId: text("rd_crm_deal_id"),
  rdCrmDealLink: text("rd_crm_deal_link"),
  cnpjDetails: jsonb("cnpj_details").default({}).notNull(),
  customFields: jsonb("custom_fields").$type<Record<string, unknown>>().default({}).notNull(),
  entryChannel: text("entry_channel"),
  firstSource: text("first_source"),
  firstCampaign: text("first_campaign"),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  utmContent: text("utm_content"),
  utmTerm: text("utm_term"),
  clickId: text("click_id"),
  landingPage: text("landing_page"),
  sectorOrigin: text("sector_origin"),
  isLegacy: boolean("is_legacy").default(false).notNull(),
  isTest: boolean("is_test").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantPhoneIdx: index("idx_contacts_tenant_phone").on(table.tenantId, table.phone),
  tenantWalletIdx: index("idx_contacts_tenant_wallet").on(table.tenantId, table.walletOperatorId),
  tenantAccountIdx: index("idx_contacts_tenant_account").on(table.tenantId, table.accountId),
  marketingSyncIdx: index("idx_contacts_marketing_sync").on(table.tenantId, table.isTest, table.updatedAt, table.id),
}));

// Múltiplos números de telefone por contato (Comercial, Pessoal, Fixo, WhatsApp, Financeiro, Outro)
export const contactPhones = pgTable("contact_phones", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }).notNull(),
  phone: text("phone").notNull(),
  phoneIdentity: text("phone_identity").notNull(),
  type: text("type").default("commercial").notNull(), // 'commercial' | 'personal' | 'landline' | 'whatsapp' | 'financial' | 'other'
  label: text("label"),
  isPrimary: boolean("is_primary").default(false).notNull(),
  hasWhatsapp: boolean("has_whatsapp").default(true).notNull(),
  whatsappJid: text("whatsapp_jid"),
  whatsappUserId: text("whatsapp_user_id"),
  position: integer("position").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantContactIdx: index("idx_contact_phones_tenant_contact").on(table.tenantId, table.contactId, table.isPrimary, table.position),
  tenantIdentityIdx: index("idx_contact_phones_tenant_identity").on(table.tenantId, table.phoneIdentity),
  contactIdentityUniqIdx: uniqueIndex("idx_contact_phones_contact_identity_uniq").on(table.tenantId, table.contactId, table.phoneIdentity).where(sql`phone_identity <> ''`),
}));

// Additional individual WhatsApp sessions. Corporate credentials remain in channelConfigs.
export const whatsappConnections = pgTable("whatsapp_connections", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  provider: text("provider").default("baileys").notNull(),
  ownerOperatorId: text("owner_operator_id").references(() => operators.id, { onDelete: "set null" }),
  enabled: boolean("enabled").default(true).notNull(),
  capturePolicy: text("capture_policy").default("selected").notNull(),
  baileysSessionStatus: text("connection_status").default("disconnected").notNull(),
  baileysPairedPhone: text("paired_phone"),
  // Auth is encrypted with tenant/connection as authenticated context.
  authEncrypted: text("auth_encrypted"),
  qrEncrypted: text("qr_encrypted"),
  qrExpiresAt: timestamp("qr_expires_at"),
  leaseToken: text("lease_token"),
  leaseUntil: timestamp("lease_until"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({ tenantIdUnique: uniqueIndex("idx_whatsapp_connections_tenant_id").on(t.tenantId, t.id) }));

export const whatsappConnectionGroupAccess = pgTable("whatsapp_connection_group_access", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  connectionId: text("connection_id").references(() => whatsappConnections.id, { onDelete: "cascade" }).notNull(),
  groupId: text("group_id").references(() => accessGroups.id, { onDelete: "cascade" }).notNull(),
  canRead: boolean("can_read").default(false).notNull(),
  canSend: boolean("can_send").default(false).notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({ groupUnique: uniqueIndex("idx_whatsapp_connection_group_access").on(t.tenantId, t.connectionId, t.groupId) }));

export const whatsappConnectionContacts = pgTable("whatsapp_connection_contacts", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  connectionId: text("connection_id").references(() => whatsappConnections.id).notNull(),
  contactId: text("contact_id").references(() => contacts.id).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({ selectedUnique: uniqueIndex("idx_whatsapp_selected_contact").on(t.tenantId, t.connectionId, t.contactId) }));

export const contactChannelIdentities = pgTable("contact_channel_identities", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  connectionId: text("connection_id").references(() => whatsappConnections.id).notNull(),
  contactId: text("contact_id").references(() => contacts.id).notNull(),
  externalId: text("external_id").notNull(),
  alias: text("alias"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({ identityUnique: uniqueIndex("idx_contact_connection_identity").on(t.tenantId, t.connectionId, t.externalId) }));

// ─── 5. CONVERSAS (Atendimentos / Filas) ─────────────────────────────────────
export const conversations = pgTable("conversations", {
  rdMarketingCycle: integer("rd_marketing_cycle").default(0).notNull(),
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }).notNull(),
  contactPhoneId: text("contact_phone_id").references(() => contactPhones.id, { onDelete: "set null" }),
  contactPhone: text("contact_phone"),
  // NULL preserves the existing corporate connection and its historical provenance.
  whatsappConnectionId: text("whatsapp_connection_id"),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }), // Null indica que está na fila ou bot
  sectorId: text("sector_id").references(() => sectors.id, { onDelete: "set null" }), // Novo campo para vincular diretamente o setor à conversa
  
  queueState: text("queue_state").default("fila").notNull(), // 'meus' | 'fila' | 'automacao' | 'finalizados'
  unreadCount: integer("unread_count").default(0).notNull(),
  
  // Controle de concorrência otimista (Entrega C) e carimbo de atualização
  version: integer("version").default(1).notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),

  lastMessageText: text("last_message_text"),
  lastMessageTime: timestamp("last_message_time").defaultNow().notNull(),

  // Flag de atenção da Supervisão ("ATENÇÃO!" no preview + 1º lugar na lista; expira ao operador responder ao cliente)
  supervisorAttentionAt: timestamp("supervisor_attention_at"),
  supervisorAttentionOperatorId: text("supervisor_attention_operator_id"),
  supervisorAttentionMessage: text("supervisor_attention_message"),
  supervisorAttentionBy: text("supervisor_attention_by"),
  supervisorAttentionMessageId: text("supervisor_attention_message_id"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantContactUniqIdx: uniqueIndex("idx_conversations_tenant_contact_uniq").on(table.tenantId, table.contactId).where(sql`whatsapp_connection_id IS NULL AND id NOT LIKE 'conv-lc-%'`),
  tenantConnectionContactUniqIdx: uniqueIndex("idx_conversations_connection_contact_uniq").on(table.tenantId, table.whatsappConnectionId, table.contactId).where(sql`whatsapp_connection_id IS NOT NULL`),
  tenantOpQueueTimeIdx: index("idx_conversations_tenant_op_queue_msg_time").on(table.tenantId, table.operatorId, table.queueState, table.lastMessageTime),
  tenantContactUpdatedIdx: index("idx_conversations_tenant_contact_updated").on(table.tenantId, table.contactId, table.updatedAt),
}));

// ─── 6. MENSAGENS (Histórico de Chat & Notas Internas) ───────────────────────
export const messages = pgTable(
  "messages",
  {
    id: text("id").primaryKey(), // ID interno estável
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    conversationId: text("conversation_id")
      .references(() => conversations.id, { onDelete: "cascade" })
      .notNull(),

    senderType: text("sender_type").notNull(), // 'client' | 'agent' | 'bot' | 'system'
    senderName: text("sender_name").notNull(), // Ex: "Pedro Silva" ou "Fagner (Vendedor)"

    content: text("content").notNull(),
    isInternalNote: boolean("is_internal_note").default(false).notNull(), // TRUE renderiza como nota amarela

    quotedMessageId: text("quoted_message_id"),
    quotedMessageSender: text("quoted_message_sender"),
    quotedMessageContent: text("quoted_message_content"),

    // Interpretação textual de mídia feita pelo Gemini (imagem, áudio, PDF).
    mediaInterpretation: text("media_interpretation"),

    // ── Transporte Universal & Fila Confiável de Mensagens (Entregas A & B) ───────
    externalId: text("external_id"), // ID externo retornado pelo WhatsApp (Baileys stanzaId / Meta wamid)
    provider: text("provider").default("baileys"), // 'baileys' | 'meta' | 'system' | 'internal'
    whatsappConnectionId: text("whatsapp_connection_id"),
    direction: text("direction").default("inbound"), // 'inbound' | 'outbound'
    status: text("status").default("accepted").notNull(), // 'pending' | 'sending' | 'accepted' | 'delivered' | 'read' | 'failed' | 'unknown'
    idempotencyKey: text("idempotency_key"), // clientMessageId enviado pelo frontend para evitar envios duplicados
    errorMessage: text("error_message"),
    retryCount: integer("retry_count").default(0).notNull(),
    nextRetryAt: timestamp("next_retry_at"),
    leaseToken: text("lease_token"),
    leaseUntil: timestamp("lease_until"),
    metaDetails: jsonb("meta_details").$type<Record<string, unknown>>().default({}).notNull(),
    metaPricing: jsonb("meta_pricing").$type<Record<string, unknown>>(),
    metaStatusAt: timestamp("meta_status_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),

    sentAt: timestamp("sent_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantConvSentIdx: index("idx_messages_tenant_conv_sent").on(
      table.tenantId,
      table.conversationId,
      table.sentAt,
    ),
    tenantExternalIdx: index("idx_messages_tenant_external").on(table.tenantId, table.externalId),
    tenantIdempotencyUnique: uniqueIndex("idx_messages_tenant_idempotency_uniq")
      .on(table.tenantId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
  }),
);

// ─── 7. RESPOSTAS RÁPIDAS (Templates por Tenant) ────────────────────────────
export const quickResponses = pgTable("quick_responses", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  shortcut: text("shortcut").notNull(), // Ex: "/cnpj"
  text: text("text").notNull(),
  description: text("description"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Templates oficiais da Meta: a Meta é a fonte do conteúdo/status; guardamos o
// vínculo das variáveis internas e o último retrato para a interface.
export const metaMessageTemplates = pgTable("meta_message_templates", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  metaTemplateId: text("meta_template_id").notNull(),
  name: text("name").notNull(),
  language: text("language").notNull(),
  category: text("category").notNull(),
  status: text("status").notNull(),
  bodyText: text("body_text").notNull(),
  components: jsonb("components").$type<unknown[]>().notNull(),
  bindings: jsonb("bindings").$type<Record<string, "customer_name" | "operator_name" | "manual">>().default({}).notNull(),
  customGroups: jsonb("custom_groups").$type<string[]>().default([]).notNull(),
  allPipelines: boolean("all_pipelines").default(true).notNull(),
  pipelineIds: jsonb("pipeline_ids").$type<string[]>().default([]).notNull(),
  stageIds: jsonb("stage_ids").$type<string[]>().default([]).notNull(),
  allSectors: boolean("all_sectors").default(true).notNull(),
  sectorIds: jsonb("sector_ids").$type<string[]>().default([]).notNull(),
  rejectedReason: text("rejected_reason"),
  lastSyncedAt: timestamp("last_synced_at").defaultNow().notNull(),
}, (table) => [uniqueIndex("meta_message_templates_tenant_meta_id_unique").on(table.tenantId, table.metaTemplateId)]);

// Grupos internos personalizados pelo usuário para organizar Templates Oficiais da Meta
export const metaTemplateGroups = pgTable("meta_template_groups", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  allPipelines: boolean("all_pipelines").default(true).notNull(),
  pipelineIds: jsonb("pipeline_ids").$type<string[]>().default([]).notNull(),
  stageIds: jsonb("stage_ids").$type<string[]>().default([]).notNull(),
  allSectors: boolean("all_sectors").default(true).notNull(),
  sectorIds: jsonb("sector_ids").$type<string[]>().default([]).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_meta_template_groups_tenant").on(table.tenantId),
]);

// ─── 8. ARQUIVOS E MÍDIAS PERSISTIDOS (Híbrido: PostgreSQL base64 + Object Storage Bucket) ───────
export const mediaFiles = pgTable("media_files", {
  id: text("id").primaryKey(), // o messageId da mídia
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }), // Isolamento por tenant
  conversationId: text("conversation_id"),
  fileName: text("file_name"),
  mimeType: text("mime_type").notNull(),
  fileSize: integer("file_size"),
  base64Data: text("base64_data"),
  storageProvider: text("storage_provider").default("postgres_base64").notNull(), // 'postgres_base64' | 's3_bucket'
  storageKey: text("storage_key"),
  sha256: text("sha256"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_media_files_tenant_conv").on(table.tenantId, table.conversationId),
  index("idx_media_files_tenant_name_size").on(table.tenantId, table.fileName, table.fileSize),
  index("idx_media_files_tenant_storage_key").on(table.tenantId, table.storageKey),
]);

// ─── 8.5. RECEBIMENTOS PENDENTES (Caixa de entrada durável para Webhooks / Eventos) ───────
export const pendingInbounds = pgTable(
  "pending_inbounds",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    provider: text("provider").notNull(), // 'baileys' | 'meta'
    whatsappConnectionId: text("whatsapp_connection_id"),
    externalEventId: text("external_event_id"), // ID do evento do provedor para deduplicação
    payload: jsonb("payload").notNull(),
    status: text("status").default("pending").notNull(), // 'pending' | 'processing' | 'processed' | 'failed'
    attempts: integer("attempts").default(0).notNull(),
    nextRetryAt: timestamp("next_retry_at"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    processedAt: timestamp("processed_at"),
  },
  (table) => ({
    tenantEventUnique: uniqueIndex("idx_pending_inbounds_tenant_event_uniq")
      .on(table.tenantId, table.externalEventId)
      .where(sql`${table.externalEventId} IS NOT NULL`),
  }),
);

// ─── 9. SESSÕES DE CHAMADA (Ligações WebRTC) ─────────────────────────────────
export const callSessions = pgTable("call_sessions", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
  roomId: text("room_id").notNull().unique(),          // UUID único da sala WebRTC
  status: text("status").default("waiting").notNull(), // 'waiting' | 'active' | 'ended' | 'missed'
  startedAt: timestamp("started_at"),                  // Quando o cliente entrou
  endedAt: timestamp("ended_at"),                      // Quando a chamada encerrou
  durationSeconds: integer("duration_seconds"),         // Duração total em segundos
  transcription: text("transcription"),                // Texto da transcrição (Groq Whisper)
  transcriptionMessageId: text("transcription_message_id"), // ID da nota interna gerada no chat
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 9. LOGS DE TEMPO DE RESPOSTA (SLA Engine) ───────────────────────────────
// Cada linha representa um ciclo: cliente enviou mensagem → agente respondeu.
// Quando o agente ainda não respondeu, agentResponseAt e responseTimeSeconds ficam null.
export const responseTimeLogs = pgTable("response_time_logs", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),

  clientMessageId: text("client_message_id").notNull(),       // ID da mensagem do cliente que abriu o ciclo
  clientMessageAt: timestamp("client_message_at").notNull(),  // Quando o cliente enviou

  agentResponseId: text("agent_response_id"),                 // ID da primeira resposta do agente (null = pendente)
  agentResponseAt: timestamp("agent_response_at"),            // Quando o agente respondeu
  responseTimeSeconds: integer("response_time_seconds"),      // Delta calculado em segundos

  isOverdue: boolean("is_overdue").default(false).notNull(),  // TRUE quando passou do limite de SLA
  overdueThresholdSeconds: integer("overdue_threshold_seconds").default(900).notNull(), // Limite em seg (default 15min)
  overdueNotifiedAt: timestamp("overdue_notified_at"),        // Quando foi marcado como overdue

  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 10. AUDITORIAS DE CONVERSA POR I.A. ─────────────────────────────────────
// Uma linha por conversa finalizada. A IA analisa a transcrição completa
// e gera score, sentimento, flags de problema e insights acionáveis.
export const aiConversationAudits = pgTable("ai_conversation_audits", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .references(() => tenants.id, { onDelete: "cascade" })
    .notNull(),
  conversationId: text("conversation_id")
    .references(() => conversations.id, { onDelete: "cascade" })
    .notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
  contactName: text("contact_name"), // Desnormalizado para exibição rápida sem joins

  // ── Resultado estruturado da IA ──
  performanceScore: integer("performance_score"), // 0-100
  clientSentiment: text("client_sentiment"), // 'satisfeito' | 'neutro' | 'frustrado'

  // ── Flags booleanas de problema (indexáveis e filtráveis) ──
  hadLongResponseGap: boolean("had_long_response_gap").default(false).notNull(),
  hadMissedObjection: boolean("had_missed_objection").default(false).notNull(),
  hadRudeLanguage: boolean("had_rude_language").default(false).notNull(),
  hadNoFollowUp: boolean("had_no_follow_up").default(false).notNull(),

  // ── Textos gerados pela IA ──
  summary: text("summary"), // Resumo em 2-3 linhas do que aconteceu
  strengths: text("strengths"), // O que o vendedor fez bem (específico)
  weaknesses: text("weaknesses"), // O que o vendedor errou (com ref. à mensagem)
  actionableInsight: text("actionable_insight"), // 1 frase direta para o gestor agir

  // ── Evolução Qualidade, NPS Implícito IA, Recorrências & Peças Faltantes (0082) ──
  sectorId: text("sector_id").references(() => sectors.id, { onDelete: "set null" }),
  auditProfile: text("audit_profile").default("comercial").notNull(), // 'comercial' | 'pos_venda' | 'pecas' | 'financeiro' | 'geral'
  npsScore: integer("nps_score"), // 0..10 (Promotor 9-10, Neutro 7-8, Detrator 0-6)
  npsBand: text("nps_band"), // 'promoter' | 'passive' | 'detractor'
  recurrenceCategoryKey: text("recurrence_category_key"),
  recurrenceCategoryLabel: text("recurrence_category_label"),
  recurrenceSubtheme: text("recurrence_subtheme"),
  machineModel: text("machine_model"),
  issueResolved: boolean("issue_resolved"),
  hasMissingPartSignal: boolean("has_missing_part_signal").default(false).notNull(),

  rawAiResponse: jsonb("raw_ai_response"), // JSON bruto para auditoria futura

  // ── Controle de processamento ──
  status: text("status").default("pending").notNull(), // 'pending' | 'processing' | 'done' | 'error'
  errorMessage: text("error_message"),
  auditedAt: timestamp("audited_at"),
  leaseToken: text("lease_token"),
  leaseUntil: timestamp("lease_until"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 11. MÉTRICAS DIÁRIAS POR OPERADOR (Pré-calculadas) ──────────────────────
// Atualizada após cada auditoria concluída. Permite que o dashboard carregue
// instantaneamente sem queries pesadas de agregação em tempo real.
export const operatorDailyMetrics = pgTable("operator_daily_metrics", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "cascade" }).notNull(),
  operatorName: text("operator_name").notNull(),  // Desnormalizado para exibição rápida
  date: text("date").notNull(),                   // Formato 'YYYY-MM-DD'

  totalConversations: integer("total_conversations").default(0).notNull(),
  avgResponseTimeSeconds: integer("avg_response_time_seconds"),   // Tempo médio de resposta do dia
  maxResponseTimeSeconds: integer("max_response_time_seconds"),   // Pior caso do dia
  overdueCount: integer("overdue_count").default(0).notNull(),    // Qtd de respostas atrasadas

  avgPerformanceScore: integer("avg_performance_score"),          // Média dos scores da IA no dia
  satisfiedCount: integer("satisfied_count").default(0).notNull(),
  neutralCount: integer("neutral_count").default(0).notNull(),
  frustratedCount: integer("frustrated_count").default(0).notNull(),

  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ─── 12. RELATÓRIOS AUTOMÁTICOS GERADOS PELA I.A. ────────────────────────────
// Relatórios diários e semanais — v2: armazena StoredReport JSON completo + workflow de aprovação.
export const aiReports = pgTable("ai_reports", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  type: text("type").notNull(),           // 'daily' | 'weekly'
  period: text("period").notNull(),       // 'YYYY-MM-DD' para daily, 'YYYY-WNN' para weekly
  scopeKey: text("scope_key").default("all").notNull(), // 'all' ou chave determinística dos setores
  scopeLabel: text("scope_label"),        // Ex: "Minha Gestão (Suporte Técnico, Pós venda)"
  scopeSectorIds: jsonb("scope_sector_ids").$type<string[]>().default([]).notNull(),

  reportMarkdown: text("report_markdown").notNull(), // Markdown para envio WhatsApp/Email
  reportData: jsonb("report_data"),                  // StoredReport JSON completo (v2)

  // ── Campos v2 (Relatórios IA insight-navigator) ──
  stage: text("stage").default("rascunho").notNull(),        // 'rascunho' | 'revisao' | 'aprovado' | 'enviado'
  currentVersion: text("current_version").default("v1").notNull(),
  headline: text("headline"),
  summary: text("summary"),
  confidence: integer("confidence").default(90),

  generatedAt: timestamp("generated_at").defaultNow().notNull(),
});

// ─── 12b. VERSÕES DOS RELATÓRIOS DE I.A. ─────────────────────────────────────
// Cada relatório pode ter múltiplas versões (regenerações, ajustes editoriais).
export const aiReportVersions = pgTable("ai_report_versions", {
  id: text("id").primaryKey(),
  reportId: text("report_id").references(() => aiReports.id, { onDelete: "cascade" }).notNull(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  version: text("version").notNull(),           // "v1", "v2"
  createdAt: text("created_at").notNull(),       // "03/08/2026, 18:00" (display format)
  author: text("author").notNull(),             // "IA · sla_advisor" ou nome do revisor
  note: text("note").notNull(),
  stage: text("stage").default("rascunho").notNull(),
  reportData: jsonb("report_data"),              // Snapshot do StoredReport nesta versão
});

// ─── 12c. FEEDBACK POR SEÇÃO DOS RELATÓRIOS DE I.A. ──────────────────────────
// Feedback granular (thumbs up/down + comentário) por seção de cada versão.
export const aiReportFeedback = pgTable("ai_report_feedback", {
  id: text("id").primaryKey(),
  reportId: text("report_id").references(() => aiReports.id, { onDelete: "cascade" }).notNull(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  version: text("version").notNull(),           // "v1"
  sectionId: text("section_id").notNull(),       // "resumo", "volume", "destaques", etc.
  vote: text("vote"),                           // "up", "down", null
  comment: text("comment").default(""),
  operatorId: text("operator_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 12d. CLASSIFICAÇÃO IA DE EXPECTATIVA DE RESPOSTA NA CENTRAL DE ALERTAS ──
// Cache persistido (por tenant + conversa + lastClientMessageId) da classificação
// contextual Vertex AI que identifica encerramentos/cortesias/retornos futuros
// para não poluir a aba Alertas nem penalizar SLA indevidamente.
export const conversationAlertAssessments = pgTable(
  "conversation_alert_assessments",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    conversationId: text("conversation_id")
      .references(() => conversations.id, { onDelete: "cascade" })
      .notNull(),
    lastClientMessageId: text("last_client_message_id").notNull(),
    lastClientMessageAt: timestamp("last_client_message_at").notNull(),
    classification: text("classification").notNull(), // 'needs_reply' | 'closing_courtesy' | 'deferred_by_client' | 'auto_reply_or_noise'
    confidence: real("confidence").default(0).notNull(),
    reason: text("reason").default("").notNull(),
    suggestedFollowupAt: timestamp("suggested_followup_at"),
    model: text("model").default("gemini-2.5-flash").notNull(),
    manualOverride: text("manual_override"), // NULL | 'force_alert' | 'force_dismiss'
    overrideByOperatorId: text("override_by_operator_id").references(() => operators.id, {
      onDelete: "set null",
    }),
    overrideAt: timestamp("override_at"),
    overrideNote: text("override_note"),
    assessedAt: timestamp("assessed_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantConvUniqIdx: uniqueIndex("idx_conv_alert_assess_tenant_conv").on(
      table.tenantId,
      table.conversationId,
    ),
    tenantConvMsgIdx: index("idx_conv_alert_assess_tenant_msg").on(
      table.tenantId,
      table.conversationId,
      table.lastClientMessageId,
    ),
  }),
);

// ─── 12e. CATEGORIAS DE RECORRÊNCIA CONFIGURÁVEIS POR TENANT (0082) ──────────
export const recurrenceCategories = pgTable(
  "recurrence_categories",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    description: text("description").default(""),
    appliesToProfiles: jsonb("applies_to_profiles")
      .$type<string[]>()
      .default(["pos_venda", "pecas", "geral"])
      .notNull(),
    color: text("color").default("#2563eb"),
    sortOrder: integer("sort_order").default(0).notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantKeyUniqIdx: uniqueIndex("idx_recurrence_categories_tenant_key").on(
      table.tenantId,
      table.key,
    ),
  }),
);

// ─── 12f. SINAIS DE PEÇAS & INSUMOS FALTANTES DETECTADOS POR I.A. (0082) ─────
export const aiMissingPartsSignals = pgTable(
  "ai_missing_parts_signals",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    conversationId: text("conversation_id")
      .references(() => conversations.id, { onDelete: "cascade" })
      .notNull(),
    auditId: text("audit_id").references(() => aiConversationAudits.id, {
      onDelete: "set null",
    }),
    operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
    sectorId: text("sector_id").references(() => sectors.id, { onDelete: "set null" }),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    contactName: text("contact_name"),
    partNameRaw: text("part_name_raw").notNull(),
    partNameNormalized: text("part_name_normalized").notNull(),
    partType: text("part_type").default("peca").notNull(), // 'peca' | 'insumo' | 'equipamento'
    machineModel: text("machine_model"),
    evidenceQuote: text("evidence_quote").notNull(),
    confidence: real("confidence").default(0.8).notNull(),
    status: text("status").default("open").notNull(), // 'open' | 'sent_to_purchasing' | 'restocked' | 'false_positive'
    statusNote: text("status_note"),
    statusUpdatedBy: text("status_updated_by").references(() => operators.id, {
      onDelete: "set null",
    }),
    statusUpdatedAt: timestamp("status_updated_at"),
    detectedAt: timestamp("detected_at").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantConvPartUniqIdx: uniqueIndex("idx_missing_parts_tenant_conv_part").on(
      table.tenantId,
      table.conversationId,
      table.partNameNormalized,
    ),
  }),
);

// ─── 12g. DECKS DE APRESENTAÇÃO / ONE-ON-ONE (CACHE & EDIÇÕES 0082) ──────────
export const oneOnOneDecks = pgTable("one_on_one_decks", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .references(() => tenants.id, { onDelete: "cascade" })
    .notNull(),
  scopeKey: text("scope_key").notNull(),
  periodKey: text("period_key").notNull(),
  mode: text("mode").default("team").notNull(), // 'team' | 'individual'
  targetOperatorId: text("target_operator_id"),
  payloadJson: jsonb("payload_json").notNull(),
  editedOverrides: jsonb("edited_overrides").default({}).notNull(),
  createdBy: text("created_by").references(() => operators.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ─── 13. TEMPLATES INDIVIDUAIS DOS OPERADORES ───────────────────────────────
export const operatorTemplates = pgTable("operator_templates", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "cascade" }).notNull(),
  title: text("title").notNull(),
  text: text("text").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 14. TAREFAS SINCRONIZADAS DO RD STATION CRM ──────────────────────────────
export const tasks = pgTable("tasks", {
  id: text("id").primaryKey(), // ID da tarefa vindo do RD Station CRM
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  status: text("status").notNull(),
  dueDate: timestamp("due_date"),
  description: text("description"),
  dealId: text("deal_id"),
  dealName: text("deal_name"),
  clientName: text("client_name"),
  clientPhone: text("client_phone"),
  chatContactId: text("chat_contact_id").references(() => contacts.id, { onDelete: "set null" }),
  chatConversationId: text("chat_conversation_id").references(() => conversations.id, { onDelete: "set null" }),
  operatorEmail: text("operator_email"), // E-mail do operador responsável (para filtro individual)
  createdAt: timestamp("created_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ═══════════════════════════════════════════════════════════════════════════
// 💼 MÓDULO CONVERSAS + CRM (Fase 1: Fundação & Núcleo de Dados)
// Isolamento mandatório por tenantId NOT NULL em 100% das entidades.
// ═══════════════════════════════════════════════════════════════════════════

// ─── 14.1. HISTÓRICO DE CLIENTE / CONTA DO CONTATO ──────────────────────────
// Registra trocas de empresa de um contato sem reescrever dados históricos.
export const crmContactAccountHistory = pgTable("crm_contact_account_history", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }).notNull(),
  accountId: text("account_id").references(() => crmAccounts.id, { onDelete: "set null" }),
  reason: text("reason"),
  changedByOperatorId: text("changed_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantContactIdx: index("idx_crm_contact_acc_hist_tenant_contact").on(table.tenantId, table.contactId),
}));

// ─── 14.2. VÍNCULO HISTÓRICO CONTA ↔ CONVERSA ───────────────────────────────
// Permite contextualizar um atendimento à empresa compradora mesmo sem card criado.
export const crmAccountConversations = pgTable("crm_account_conversations", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  accountId: text("account_id").references(() => crmAccounts.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "cascade" }).notNull(),
  contextNote: text("context_note"),
  createdByOperatorId: text("created_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantAccConvIdx: uniqueIndex("idx_crm_acc_conv_tenant_acc_conv_uniq").on(table.tenantId, table.accountId, table.conversationId),
}));

// ─── 14.3. FUNIS DE VENDAS (Pipelines) ──────────────────────────────────────
export const crmPipelines = pgTable("crm_pipelines", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  mode: text("mode").default("commercial").notNull(), // 'commercial' | 'service'
  serviceConfig: jsonb("service_config").$type<Record<string, unknown>>().default({}).notNull(),
  protocolSequence: integer("protocol_sequence").default(0).notNull(),
  orderIndex: integer("order_index").default(0).notNull(),
  isDefault: boolean("is_default").default(false).notNull(),
  color: text("color").default("#0284c7").notNull(),
  coolingDays: integer("cooling_days").default(10).notNull(), // Alerta de estagnação / esfriando
  rdPipelineId: text("rd_pipeline_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantOrderIdx: index("idx_crm_pipelines_tenant_order").on(table.tenantId, table.orderIndex),
}));

// ─── 14.4. ETAPAS DOS FUNIS (Stages) ────────────────────────────────────────
export const crmStages = pgTable("crm_stages", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  pipelineId: text("pipeline_id").references(() => crmPipelines.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  orderIndex: integer("order_index").default(0).notNull(),
  isWinStage: boolean("is_win_stage").default(false).notNull(),
  isLossStage: boolean("is_loss_stage").default(false).notNull(),
  requiredFields: jsonb("required_fields").$type<string[]>().default([]).notNull(),
  rdStageId: text("rd_stage_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantPipelineOrderIdx: index("idx_crm_stages_tenant_pipeline_order").on(table.tenantId, table.pipelineId, table.orderIndex),
}));

// Configurações editoriais e de esfriamento por etapa. Tabela separada para que
// a leitura operacional dos funis continue válida durante a migração aditiva.
export const crmStageSettings = pgTable("crm_stage_settings", {
  stageId: text("stage_id").primaryKey().references(() => crmStages.id, { onDelete: "cascade" }),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  abbreviation: text("abbreviation"),
  objective: text("objective"),
  description: text("description"),
  coolingEnabled: boolean("cooling_enabled").default(true).notNull(),
  coolingDays: integer("cooling_days").default(10).notNull(),
  slaEnabled: boolean("sla_enabled").default(false).notNull(),
  slaDuration: integer("sla_duration"),
  slaUnit: text("sla_unit").default("hours").notNull(), // 'hours' | 'days'
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantStageIdx: index("idx_crm_stage_settings_tenant_stage").on(table.tenantId, table.stageId),
}));

// ─── 14.5. NEGOCIAÇÕES / CARDS (Deals) ───────────────────────────────────────
export const crmDeals = pgTable("crm_deals", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  title: text("title").notNull(),
  accountId: text("account_id").references(() => crmAccounts.id, { onDelete: "set null" }),
  pipelineId: text("pipeline_id").references(() => crmPipelines.id, { onDelete: "cascade" }).notNull(),
  stageId: text("stage_id").references(() => crmStages.id, { onDelete: "cascade" }).notNull(),
  status: text("status").default("open").notNull(), // 'open' | 'won' | 'lost' | 'paused'
  value: numeric("value", { precision: 12, scale: 2 }),
  currency: text("currency").default("BRL").notNull(),
  expectedCloseDate: timestamp("expected_close_date"),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }), // Vendedor responsável
  entryChannel: text("entry_channel"),
  source: text("source"),
  campaign: text("campaign"),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  utmContent: text("utm_content"),
  utmTerm: text("utm_term"),
  clickId: text("click_id"),
  landingPage: text("landing_page"),
  originalPipelineId: text("original_pipeline_id"),
  sectorOrigin: text("sector_origin"),
  sectorCurrent: text("sector_current"),
  rating: integer("rating").default(0).notNull(), // 0 a 5 estrelas / qualificação
  lossReason: text("loss_reason"),
  pausedReason: text("paused_reason"),
  rdDealId: text("rd_deal_id"),
  rdDealUrl: text("rd_deal_url"),
  customFields: jsonb("custom_fields").default({}).notNull(),
  version: integer("version").default(1).notNull(), // Concorrência otimista
  aiPriorityScore: integer("ai_priority_score"),
  aiPriorityLevel: text("ai_priority_level"), // 'baixa' | 'media' | 'alta' | 'critica'
  aiPriorityReason: text("ai_priority_reason"),
  aiPriorityUpdatedAt: timestamp("ai_priority_updated_at"),
  lastActivityAt: timestamp("last_activity_at").defaultNow().notNull(),
  wonAt: timestamp("won_at"),
  lostAt: timestamp("lost_at"),
  closedAt: timestamp("closed_at"),
  closedByOperatorId: text("closed_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  // Campos da Modalidade Pós-Venda / Suporte Técnico (0083)
  protocolNumber: text("protocol_number"),
  servicePriority: text("service_priority"), // 'baixa' | 'normal' | 'alta' | 'critica'
  slaDueAt: timestamp("sla_due_at"),
  slaPausedAt: timestamp("sla_paused_at"),
  slaPausedTotalSeconds: integer("sla_paused_total_seconds").default(0).notNull(),
  resolutionOutcome: text("resolution_outcome"),
  isRetentionSaved: boolean("is_retention_saved").default(false).notNull(),
  originDealId: text("origin_deal_id"),
  reopenCount: integer("reopen_count").default(0).notNull(),
  lastReopenedAt: timestamp("last_reopened_at"),
  csatScore: integer("csat_score"), // 1..5
  csatComment: text("csat_comment"),
  csatSentAt: timestamp("csat_sent_at"),
  csatRespondedAt: timestamp("csat_responded_at"),
  isLegacy: boolean("is_legacy").default(false).notNull(),
  isTest: boolean("is_test").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantPipelineStageIdx: index("idx_crm_deals_tenant_pipeline_stage").on(table.tenantId, table.pipelineId, table.stageId),
  tenantStatusIdx: index("idx_crm_deals_tenant_status").on(table.tenantId, table.status),
  tenantOperatorIdx: index("idx_crm_deals_tenant_operator").on(table.tenantId, table.operatorId),
  tenantAccountIdx: index("idx_crm_deals_tenant_account").on(table.tenantId, table.accountId),
  tenantRdDealIdx: index("idx_crm_deals_tenant_rd_deal").on(table.tenantId, table.rdDealId),
  tenantIdUniqIdx: uniqueIndex("idx_crm_deals_tenant_id_uniq").on(table.tenantId, table.id),
  tenantOpStatusIdx: index("idx_crm_deals_tenant_op_status").on(table.tenantId, table.operatorId, table.status),
  tenantStatusClosedIdx: index("idx_crm_deals_tenant_status_closed").on(table.tenantId, table.status, table.closedAt),
  tenantClosedByIdx: index("idx_crm_deals_tenant_closed_by").on(table.tenantId, table.closedByOperatorId, table.closedAt),
  tenantPipeStageUpdatedIdx: index("idx_crm_deals_tenant_pipe_stage_updated").on(table.tenantId, table.pipelineId, table.stageId, table.updatedAt),
  tenantStatusUpdatedIdx: index("idx_crm_deals_tenant_status_updated").on(table.tenantId, table.status, table.updatedAt),
  marketingSyncIdx: index("idx_crm_deals_marketing_sync").on(table.tenantId, table.isTest, table.updatedAt, table.id),
  marketingCreatedIdx: index("idx_crm_deals_marketing_created").on(table.tenantId, table.isTest, table.createdAt, table.id),
  marketingSectorsIdx: index("idx_crm_deals_marketing_sectors").on(table.tenantId, table.sectorOrigin, table.sectorCurrent),
  serviceProtocolIdx: index("idx_crm_deals_tenant_protocol").on(table.tenantId, table.protocolNumber),
  serviceOriginDealIdx: index("idx_crm_deals_tenant_origin_deal").on(table.tenantId, table.originDealId),
  servicePipeSlaDueIdx: index("idx_crm_deals_tenant_pipe_sla_due").on(table.tenantId, table.pipelineId, table.slaDueAt),
}));

// ─── 14.6. PARTICIPANTES DA NEGOCIAÇÃO (Contatos N:N) ────────────────────────
export const crmDealContacts = pgTable("crm_deal_contacts", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }).notNull(),
  role: text("role").default("buyer").notNull(), // 'buyer' | 'technical' | 'decision_maker' | 'user' | 'other'
  isPrimary: boolean("is_primary").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealContactIdx: uniqueIndex("idx_crm_deal_contacts_tenant_deal_contact_uniq").on(table.tenantId, table.dealId, table.contactId),
  primaryLookupIdx: index("idx_crm_deal_contacts_primary_lookup").on(table.tenantId, table.dealId, table.isPrimary, table.createdAt),
}));

// ─── 14.7. VÍNCULO N:N CONVERSAS ↔ NEGOCIAÇÕES ─────────────────────────────
// Uma conversa pode tratar de múltiplos negócios; um negócio pode reunir vários atendimentos.
export const crmConversationDeals = pgTable("crm_conversation_deals", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  origin: text("origin").default("chat").notNull(), // 'chat' | 'crm' | 'auto_sdr'
  createdByOperatorId: text("created_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  unlinkedAt: timestamp("unlinked_at"),
  unlinkedByOperatorId: text("unlinked_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
}, (table) => ({
  activeUniqIdx: uniqueIndex("idx_crm_conv_deals_active_uniq").on(table.tenantId, table.conversationId, table.dealId).where(sql`is_active = true`),
  tenantConvIdx: index("idx_crm_conv_deals_tenant_conv").on(table.tenantId, table.conversationId),
  tenantDealIdx: index("idx_crm_conv_deals_tenant_deal").on(table.tenantId, table.dealId),
}));

// A seleção operacional é independente dos vínculos históricos N:N.
export const conversationDealContexts = pgTable("conversation_deal_contexts", {
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "cascade" }).primaryKey(),
  currentDealId: text("current_deal_id").references(() => crmDeals.id, { onDelete: "set null" }),
  previousDealId: text("previous_deal_id").references(() => crmDeals.id, { onDelete: "set null" }),
  selectionRequired: boolean("selection_required").default(false).notNull(),
  version: integer("version").default(1).notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealIdx: index("idx_conversation_deal_context_tenant_deal").on(table.tenantId, table.currentDealId),
}));

// ─── 14.8. ATIVIDADES DA NEGOCIAÇÃO (Tarefas, Notas, Reuniões) ───────────────
export interface CrmNoteEditEntry {
  editedAt: string;
  operatorId: string | null;
  operatorName: string;
}

export const crmDealActivities = pgTable("crm_deal_activities", {
  rdMarketingCycle: integer("rd_marketing_cycle").default(0).notNull(),
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
  type: text("type").notNull(), // 'task' | 'note' | 'call' | 'meeting' | 'system_event'
  title: text("title").notNull(),
  description: text("description"),
  status: text("status").default("pending").notNull(), // 'pending' | 'completed' | 'cancelled'
  dueDate: timestamp("due_date"),
  completedAt: timestamp("completed_at"),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
  assignedToOperatorId: text("assigned_to_operator_id").references(() => operators.id, { onDelete: "set null" }),
  assignedToOperatorIds: jsonb("assigned_to_operator_ids").$type<string[]>().default([]).notNull(),
  editHistory: jsonb("edit_history").$type<CrmNoteEditEntry[]>().default([]).notNull(),
  isPinned: boolean("is_pinned").default(false).notNull(),
  pinnedAt: timestamp("pinned_at"),
  pinnedByOperatorId: text("pinned_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  completionNote: text("completion_note"),
  rdTaskId: text("rd_task_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealIdx: index("idx_crm_deal_activities_tenant_deal").on(table.tenantId, table.dealId),
  tenantStatusDueIdx: index("idx_crm_deal_activities_tenant_status_due").on(table.tenantId, table.status, table.dueDate),
  tenantAssigneeStatusDueIdx: index("idx_crm_activities_tenant_assignee_status_due").on(table.tenantId, table.assignedToOperatorId, table.status, table.dueDate),
  activeTasksDueIdx: index("idx_crm_activities_active_tasks_due").on(table.tenantId, table.dueDate, table.createdAt).where(sql`status != 'cancelled' AND type NOT IN ('note', 'system_event')`),
  pendingTasksDueIdx: index("idx_crm_activities_pending_tasks_due").on(table.tenantId, table.dueDate).where(sql`status = 'pending' AND type NOT IN ('note', 'system_event')`),
}));

// ─── 14.9. EVIDÊNCIAS DE MENSAGENS EM ATIVIDADES/DEALS ──────────────────────
export const crmActivityMessages = pgTable("crm_activity_messages", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  activityId: text("activity_id").references(() => crmDealActivities.id, { onDelete: "cascade" }),
  messageId: text("message_id").references(() => messages.id, { onDelete: "cascade" }).notNull(),
  markedByOperatorId: text("marked_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealIdx: index("idx_crm_activity_msgs_tenant_deal").on(table.tenantId, table.dealId),
  tenantMsgIdx: index("idx_crm_activity_msgs_tenant_msg").on(table.tenantId, table.messageId),
}));

// ─── 14.10. AUDITORIA IMUTÁVEL DE EVENTOS COMERCIAIS ────────────────────────
export const crmDealEvents = pgTable("crm_deal_events", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  eventType: text("event_type").notNull(), // 'created' | 'stage_changed' | 'status_changed' | 'value_changed' | 'operator_changed' | 'contact_linked' | 'contact_unlinked' | 'conversation_linked' | 'conversation_unlinked'
  fromStageId: text("from_stage_id"),
  toStageId: text("to_stage_id"),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  metadata: jsonb("metadata").default({}).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
  actorType: text("actor_type"), // 'human' | 'ai' | 'system'
  sourceChannel: text("source_channel"), // 'crm_ui' | 'api' | 'mcp' | 'webhook' | 'import'
  actorName: text("actor_name"),
  clientIp: text("client_ip"),
  mcpKeyId: text("mcp_key_id"),
  mcpKeyLabel: text("mcp_key_label"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealCreatedIdx: index("idx_crm_deal_events_tenant_deal_created").on(table.tenantId, table.dealId, table.createdAt),
  tenantChannelCreatedIdx: index("idx_crm_deal_events_tenant_channel_created").on(table.tenantId, table.sourceChannel, table.createdAt),
}));

// Histórico administrativo independente dos registros de origem, inclusive após exclusão definitiva.
export const crmActionHistory = pgTable("crm_action_history", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
  operatorName: text("operator_name").notNull(),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id"),
  actorType: text("actor_type"), // 'human' | 'ai' | 'system'
  sourceChannel: text("source_channel"), // 'crm_ui' | 'api' | 'mcp' | 'webhook' | 'import'
  clientIp: text("client_ip"),
  mcpKeyId: text("mcp_key_id"),
  mcpKeyLabel: text("mcp_key_label"),
  itemCount: integer("item_count").notNull(),
  details: jsonb("details").$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantCreatedIdx: index("idx_crm_action_history_tenant_created").on(table.tenantId, table.createdAt),
  tenantEntityIdCreatedIdx: index("idx_crm_action_history_tenant_entity_id_created").on(table.tenantId, table.entityType, table.entityId, table.createdAt),
  tenantChannelCreatedIdx: index("idx_crm_action_history_tenant_channel_created").on(table.tenantId, table.sourceChannel, table.createdAt),
}));

// ─── 14.11. PRODUTOS & CATÁLOGO COMERCIAL ─────────────────────────────────────
export const crmProducts = pgTable("crm_products", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  sku: text("sku"),
  description: text("description"),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).default("0.00").notNull(),
  unit: text("unit").default("UN").notNull(), // 'UN' | 'MILHEIRO' | 'CX' | 'PC' | 'KG' | 'L'
  category: text("category"),
  customFields: jsonb("custom_fields").$type<Record<string, unknown>>().default({}).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantActiveIdx: index("idx_crm_products_tenant_active").on(table.tenantId, table.isActive),
  tenantSkuIdx: index("idx_crm_products_tenant_sku").on(table.tenantId, table.sku),
  tenantIdUniqIdx: uniqueIndex("idx_crm_products_tenant_id_uniq").on(table.tenantId, table.id),
}));

// Definições configuradas por administradores. Valores ficam no cadastro de cada entidade.
export const crmCustomFieldDefinitions = pgTable("crm_custom_field_definitions", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  entityType: text("entity_type").notNull(), // deal | company | contact | product
  name: text("name").notNull(),
  fieldType: text("field_type").notNull(), // text | date | single | multiple | number | url
  options: jsonb("options").$type<Array<{ id: string; label: string }>>().default([]).notNull(),
  required: boolean("required").default(false).notNull(),
  requiredRule: text("required_rule").default("always").notNull(), // 'always' | 'stage_onwards'
  requiredFromStageId: text("required_from_stage_id"),
  isUnique: boolean("is_unique").default(false).notNull(),
  visibleOnCreate: boolean("visible_on_create").default(true).notNull(),
  allPipelines: boolean("all_pipelines").default(true).notNull(),
  pipelineIds: jsonb("pipeline_ids").$type<string[]>().default([]).notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantEntityOrderIdx: index("idx_crm_custom_fields_tenant_entity_order").on(table.tenantId, table.entityType, table.sortOrder),
}));

// ─── 14.12. ITENS / PRODUTOS DA NEGOCIAÇÃO ───────────────────────────────────
export const crmDealProducts = pgTable("crm_deal_products", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  productId: text("product_id").references(() => crmProducts.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 3 }).default("1.000").notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).default("0.00").notNull(),
  discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }).default("0.00").notNull(),
  totalPrice: numeric("total_price", { precision: 12, scale: 2 }).default("0.00").notNull(),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealIdx: index("idx_crm_deal_products_tenant_deal").on(table.tenantId, table.dealId),
}));

// ─── 14.13. PROPOSTAS & ORÇAMENTOS COMERCIAIS ────────────────────────────────
export const crmProposals = pgTable("crm_proposals", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  proposalNumber: text("proposal_number").notNull(),
  title: text("title").notNull(),
  status: text("status").default("draft").notNull(), // 'draft' | 'copied' | 'sent' | 'accepted' | 'rejected' | 'expired'
  subtotal: numeric("subtotal", { precision: 12, scale: 2 }).default("0.00").notNull(),
  discount: numeric("discount", { precision: 12, scale: 2 }).default("0.00").notNull(),
  total: numeric("total", { precision: 12, scale: 2 }).default("0.00").notNull(),
  paymentTerms: text("payment_terms"),
  deliveryTerms: text("delivery_terms"),
  validityDays: integer("validity_days").default(15).notNull(),
  items: jsonb("items").default([]).notNull(),
  notes: text("notes"),
  createdOperatorId: text("created_operator_id").references(() => operators.id, { onDelete: "set null" }),
  sentAt: timestamp("sent_at"),
  acceptedAt: timestamp("accepted_at"),
  rejectedAt: timestamp("rejected_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealIdx: index("idx_crm_proposals_tenant_deal").on(table.tenantId, table.dealId),
  tenantNumberIdx: uniqueIndex("idx_crm_proposals_tenant_number_uniq").on(table.tenantId, table.proposalNumber),
}));

// ─── 14.13. EXECUÇÕES DE MIGRAÇÃO E RECONCILIAÇÃO CRM (RD Station / Legado) ───
export const crmMigrationRuns = pgTable("crm_migration_runs", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  triggeredByOperatorId: text("triggered_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  source: text("source").default("rd_station_v2").notNull(),
  status: text("status").default("running").notNull(), // 'running' | 'completed' | 'failed' | 'partial'
  sourceOfTruth: text("source_of_truth").default("rd_primary").notNull(),
  report: jsonb("report").default({}).notNull(),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  finishedAt: timestamp("finished_at"),
}, (table) => ({
  tenantStartedIdx: index("idx_crm_migration_runs_tenant_started").on(table.tenantId, table.startedAt),
}));

export type CrmMigrationRun = typeof crmMigrationRuns.$inferSelect;
export type NewCrmMigrationRun = typeof crmMigrationRuns.$inferInsert;

// ─── 14.14. ARQUIVOS E DOCUMENTOS DA NEGOCIAÇÃO ─────────────────────────────
export const crmDealFiles = pgTable("crm_deal_files", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
  uploadedByOperatorId: text("uploaded_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  fileName: text("file_name").notNull(),
  fileSize: integer("file_size").notNull(),
  mimeType: text("mime_type").notNull(),
  storagePath: text("storage_path").notNull(),
  storageProvider: text("storage_provider").default("postgres_chunks").notNull(), // 'postgres_chunks' | 's3_bucket'
  storageKey: text("storage_key"),
  sha256: text("sha256"),
  metadata: jsonb("metadata").default({}).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealIdx: index("idx_crm_deal_files_tenant_deal").on(table.tenantId, table.dealId),
  tenantConvIdx: index("idx_crm_deal_files_tenant_conv").on(table.tenantId, table.conversationId),
  tenantStorageKeyIdx: index("idx_crm_deal_files_tenant_storage_key").on(table.tenantId, table.storageKey),
}));

export const crmDealFileChunks = pgTable("crm_deal_file_chunks", {
  id: text("id").primaryKey(),
  fileId: text("file_id").references(() => crmDealFiles.id, { onDelete: "cascade" }).notNull(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  chunkIndex: integer("chunk_index").notNull(),
  chunkBase64: text("chunk_base64").notNull(),
  byteLength: integer("byte_length").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  fileIdxUniq: uniqueIndex("idx_crm_deal_file_chunks_file_idx").on(table.fileId, table.chunkIndex),
  tenantFileIdx: index("idx_crm_deal_file_chunks_tenant_file").on(table.tenantId, table.fileId),
}));

// ─── 14.15. QUESTIONÁRIOS E BRIEFINGS DA NEGOCIAÇÃO ─────────────────────────
export const crmDealQuestionnaires = pgTable("crm_deal_questionnaires", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  formTitle: text("form_title").notNull(),
  version: integer("version").default(1).notNull(),
  answers: jsonb("answers").default([]).notNull(),
  filledByOperatorId: text("filled_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealIdx: index("idx_crm_deal_quest_tenant_deal").on(table.tenantId, table.dealId),
}));

// ─── 14.16. E-MAILS DA NEGOCIAÇÃO ───────────────────────────────────────────
export const crmDealEmails = pgTable("crm_deal_emails", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
  direction: text("direction").default("outbound").notNull(), // 'outbound' | 'inbound'
  fromAddress: text("from_address").notNull(),
  toAddress: text("to_address").notNull(),
  ccAddresses: jsonb("cc_addresses").default([]).notNull(),
  subject: text("subject").notNull(),
  bodyText: text("body_text"),
  bodyHtml: text("body_html"),
  sentAt: timestamp("sent_at").defaultNow().notNull(),
  isVerified: boolean("is_verified").default(true).notNull(),
  metadata: jsonb("metadata").default({}).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealIdx: index("idx_crm_deal_emails_tenant_deal").on(table.tenantId, table.dealId),
}));

// ── Valentina Agent Tables ─────────────────────────────────────────────

// ─── 15. CONFIGURAÇÕES DOS AGENTES VALENTINA ─────────────────────────────────
// Cada linha configura um dos 3 agentes (SDR, Supervisor, Vendedor) por tenant.
// O campo `config` guarda prompts, regras de roteamento e comportamento em JSONB.
export const agentConfigs = pgTable("agent_configs", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  agentType: text("agent_type").notNull(), // 'sdr' | 'supervisor' | 'vendedor'
  enabled: integer("enabled").default(0).notNull(), // 0=off, 1=on
  config: jsonb("config").default({}).notNull(), // prompts, rules, routing
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ─── TECFAG ANALYTICS PORT: domínio comercial independente do RD ────────────
// Todas as entidades têm tenantId, mesmo quando apontam para IDs globalmente únicos.
export const commercialConsultantProfiles = pgTable("commercial_consultant_profiles", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "cascade" }).notNull(),
  division: text("division"), // 'personnalite' | 'maquinas'; configurado pela gestão
  activeOnTv: boolean("active_on_tv").default(true).notNull(),
  rdUserId: text("rd_user_id"), // Identificador de usuário correspondente no RD Station CRM
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantOperatorUnique: uniqueIndex("idx_commercial_profiles_tenant_operator").on(table.tenantId, table.operatorId),
  tenantDivisionIdx: index("idx_commercial_profiles_tenant_division").on(table.tenantId, table.division),
}));

export const commercialGoals = pgTable("commercial_goals", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  month: text("month").notNull(), // YYYY-MM em America/Sao_Paulo
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "cascade" }).notNull(),
  targetValue: numeric("target_value", { precision: 15, scale: 2 }).default("0").notNull(),
  conversionRate: numeric("conversion_rate", { precision: 5, scale: 2 }).default("10").notNull(),
  createdByOperatorId: text("created_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantMonthOperatorUnique: uniqueIndex("idx_commercial_goals_tenant_month_operator").on(table.tenantId, table.month, table.operatorId),
}));

export const commercialCalendarDays = pgTable("commercial_calendar_days", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  date: text("date").notNull(), // YYYY-MM-DD no calendário comercial
  type: text("type").notNull(), // 'holiday' | 'bridge' | 'extra_work' | 'suspension'
  scope: text("scope").default("internal").notNull(),
  description: text("description").notNull(),
  affectsGoal: boolean("affects_goal").default(true).notNull(),
  createdByOperatorId: text("created_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantDateUnique: uniqueIndex("idx_commercial_calendar_tenant_date").on(table.tenantId, table.date),
}));

export const commercialDirectives = pgTable("commercial_directives", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  assignedToOperatorId: text("assigned_to_operator_id").references(() => operators.id, { onDelete: "set null" }),
  assignedByOperatorId: text("assigned_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  assignedDate: text("assigned_date").notNull(), // YYYY-MM-DD em America/Sao_Paulo
  dueAt: timestamp("due_at"),
  priority: text("priority").default("normal").notNull(),
  instruction: text("instruction").notNull(),
  snapshot: jsonb("snapshot").$type<{
    dealTitle?: string;
    dealValue?: number;
    stageId?: string;
    stageName?: string;
    ageDays?: number;
    maturityTier?: number;
    maturityDays?: number;
    daysRemaining?: number;
    division?: string;
    notificationReadAt?: string | null;
  }>().default({}).notNull(),
  status: text("status").default("pending").notNull(),
  completionNote: text("completion_note"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantDealDateUnique: uniqueIndex("idx_commercial_directives_tenant_deal_date").on(table.tenantId, table.dealId, table.assignedDate),
  tenantAssigneeDateIdx: index("idx_commercial_directives_tenant_assignee_date").on(table.tenantId, table.assignedToOperatorId, table.assignedDate),
}));

export const commercialEvidence = pgTable("commercial_evidence", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  directiveId: text("directive_id").references(() => commercialDirectives.id, { onDelete: "restrict" }).notNull(),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
  channel: text("channel").notNull(), // 'call' | 'whatsapp' | 'email'
  source: text("source").notNull(), // 'internal_record' | 'manual_report'
  status: text("status").default("completed").notNull(),
  summary: text("summary"),
  emailContent: text("email_content"),
  callId: text("call_id"),
  emailId: text("email_id"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantDirectiveIdx: index("idx_commercial_evidence_tenant_directive").on(table.tenantId, table.directiveId),
  tenantDealIdx: index("idx_commercial_evidence_tenant_deal").on(table.tenantId, table.dealId),
}));

export const commercialEvidenceMessages = pgTable("commercial_evidence_messages", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  evidenceId: text("evidence_id").references(() => commercialEvidence.id, { onDelete: "cascade" }).notNull(),
  messageId: text("message_id").references(() => messages.id, { onDelete: "cascade" }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantEvidenceMessageUnique: uniqueIndex("idx_commercial_evidence_message_unique").on(table.tenantId, table.evidenceId, table.messageId),
}));

export const commercialSettings = pgTable("commercial_settings", {
  tenantId: text("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "cascade" }),
  maturityRules: jsonb("maturity_rules").$type<Array<{ days: number; maxValue: number | null }>>().default([]).notNull(),
  excludedStageIds: jsonb("excluded_stage_ids").$type<string[]>().default([]).notNull(),
  pipelineByDivision: jsonb("pipeline_by_division").$type<{ personnalite?: string; maquinas?: string }>().default({}).notNull(),
  slaLimitMinutes: integer("sla_limit_minutes").default(15).notNull(),
  slaBuckets: jsonb("sla_buckets").$type<number[]>().default([5, 15, 30]).notNull(),
  lossReasonCategories: jsonb("loss_reason_categories").$type<Array<{ name: string; reasons: string[] }>>().default([]).notNull(),
  tvSettings: jsonb("tv_settings").$type<Record<string, unknown>>().default({}).notNull(),
  updatedByOperatorId: text("updated_by_operator_id").references(() => operators.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const commercialTransferResponseEvents = pgTable("commercial_transfer_response_events", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
  transferredAt: timestamp("transferred_at").notNull(),
  firstResponseMessageId: text("first_response_message_id").references(() => messages.id, { onDelete: "set null" }),
  firstRespondedAt: timestamp("first_responded_at"),
  durationSeconds: integer("duration_seconds"),
  status: text("status").default("pending").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  tenantOperatorTransferIdx: index("idx_commercial_transfer_tenant_operator_at").on(table.tenantId, table.operatorId, table.transferredAt),
  tenantConversationPendingIdx: index("idx_commercial_transfer_tenant_conversation_status").on(table.tenantId, table.conversationId, table.status),
}));

// Catálogos administráveis do CRM. Os registros operacionais mantêm o nome
// selecionado para preservar o histórico mesmo após o arquivamento da opção.
export const crmCatalogItems = pgTable("crm_catalog_items", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  kind: text("kind").notNull(), // segment | source | campaign | loss_reason
  name: text("name").notNull(),
  description: text("description"),
  allPipelines: boolean("all_pipelines").default(true).notNull(),
  pipelineIds: jsonb("pipeline_ids").$type<string[]>().default([]).notNull(),
  stageIds: jsonb("stage_ids").$type<string[]>().default([]).notNull(),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantKindIdx: index("idx_crm_catalog_items_tenant_kind").on(table.tenantId, table.kind),
}));

export const crmCatalogPolicies = pgTable("crm_catalog_policies", {
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  kind: text("kind").notNull(),
  allowUserCreate: boolean("allow_user_create").default(false).notNull(),
  includeStandard: boolean("include_standard").default(true).notNull(),
  disabledStandardItems: jsonb("disabled_standard_items").$type<string[]>().default([]).notNull(),
  restrictByStage: boolean("restrict_by_stage").default(false).notNull(),
  standardItemScopes: jsonb("standard_item_scopes").$type<Record<string, { allPipelines: boolean; pipelineIds: string[]; stageIds: string[] }>>().default({}).notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantKindUnique: uniqueIndex("idx_crm_catalog_policies_tenant_kind").on(table.tenantId, table.kind),
}));

// ─── 16. ESTADO DO FLUXO DO AGENTE POR CONVERSA ─────────────────────────────
// Rastreia em qual passo da conversa o agente está para cada atendimento ativo.
// Permite retomar o fluxo exatamente de onde parou após reconexão.
export const attendanceEventCycles = pgTable("attendance_event_cycles", {
  conversationId: text("conversation_id").primaryKey().references(() => conversations.id, { onDelete: "cascade" }),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  cycleId: text("cycle_id").notNull().default(sql`gen_random_uuid()::text`),
  closed: boolean("closed").notNull().default(false),
});

export const attendanceEvents = pgTable("attendance_events", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  cycleId: text("cycle_id").notNull(),
  sourceKey: text("source_key").notNull(),
  eventType: text("event_type").notNull(),
  description: text("description").notNull(),
  actorName: text("actor_name").notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "set null" }),
  actorType: text("actor_type"), // 'human' | 'ai' | 'system'
  sourceChannel: text("source_channel"), // 'crm_ui' | 'api' | 'mcp' | 'webhook' | 'import'
  clientIp: text("client_ip"),
  mcpKeyId: text("mcp_key_id"),
  mcpKeyLabel: text("mcp_key_label"),
  dealId: text("deal_id").references(() => crmDeals.id, { onDelete: "set null" }),
  pendingBinding: boolean("pending_binding").notNull().default(false),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  sourceUnique: uniqueIndex("attendance_events_tenant_id_conversation_id_source_key_key").on(table.tenantId, table.conversationId, table.sourceKey),
  timeline: index("idx_attendance_events_timeline").on(table.tenantId, table.conversationId, table.createdAt.desc(), table.id.desc()),
  pending: index("idx_attendance_events_pending").on(table.tenantId, table.conversationId, table.cycleId).where(sql`${table.pendingBinding}`),
}));

export const agentFlowStates = pgTable("agent_flow_states", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id).notNull(),
  agentType: text("agent_type").notNull(), // 'sdr' | 'supervisor' | 'vendedor'
  currentStep: text("current_step").notNull(), // 'greeting' | 'collecting_name' | etc.
  collectedData: jsonb("collected_data").default({}).notNull(),
  metadata: jsonb("metadata").default({}).notNull(),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  lastInteractionAt: timestamp("last_interaction_at").defaultNow().notNull(),
  completedAt: timestamp("completed_at"),
  outcome: text("outcome"), // 'transferred' | 'abandoned' | 'completed' | 'escalated'
});

// ─── 17. ESTADO DO ROUND ROBIN (Distribuição de Leads) ───────────────────────
// Controla a distribuição circular de leads entre operadores de cada setor.
export const roundRobinState = pgTable("round_robin_state", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  sectorId: text("sector_id").references(() => sectors.id).notNull(),
  lastAssignedOperatorId: text("last_assigned_operator_id"),
  assignmentCount: jsonb("assignment_count").default({}).notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ─── 18. MENSAGENS INTERNAS (Chat Operador ↔ Valentina) ──────────────────────
// Histórico do chat interno entre operadores e o agente Supervisor.
export const internalMessages = pgTable("internal_messages", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "cascade" }).notNull(),
  direction: text("direction").notNull(), // 'to_agent' | 'from_agent'
  agentType: text("agent_type").notNull(), // 'supervisor'
  content: text("content").notNull(),
  metadata: jsonb("metadata").default({}).notNull(),
  read: integer("read").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // ── Deduplicação de alertas repetidos (Supervisor) ──────────────────────────
  // repeatCount: quantas vezes este mesmo alerta disparou dentro da janela de 4h
  // lastFiredAt: timestamp do último disparo real (para exibir "última ocorrência")
  repeatCount: integer("repeat_count").default(1).notNull(),
  lastFiredAt: timestamp("last_fired_at").defaultNow().notNull(),
});

// ─── 19. BASE DE CONHECIMENTO VALENTINA ────────────────────────────────────
export const knowledgeFolders = pgTable("knowledge_folders", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  parentId: text("parent_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_knowledge_folders_tenant").on(table.tenantId),
]);

export const knowledgeFiles = pgTable("knowledge_files", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  folderId: text("folder_id").references(() => knowledgeFolders.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  size: text("size").notNull(),
  type: text("type").notNull(), // 'pdf' | 'word' | 'image' | 'txt' | 'md'
  format: text("format").notNull(), // 'embeddings' | 'real'
  content: text("content"), // Conteúdo textual extraído para aprendizado da IA
  storageProvider: text("storage_provider").default("inline_content").notNull(), // 'inline_content' | 's3_bucket'
  storageKey: text("storage_key"),
  sha256: text("sha256"),
  mimeType: text("mime_type"),
  fileSize: integer("file_size"),
  uploadedAt: timestamp("uploaded_at").defaultNow().notNull(),
}, (table) => [
  index("idx_knowledge_files_tenant_folder").on(table.tenantId, table.folderId),
  index("idx_knowledge_files_tenant_name").on(table.tenantId, table.name),
  index("idx_knowledge_files_tenant_format").on(table.tenantId, table.format),
  index("idx_knowledge_files_tenant_storage_key").on(table.tenantId, table.storageKey),
]);

// ─── 20. TELEMETRIA E CUSTOS DE I.A. (Vertex AI / Gemini) ─────────────────────
// Guarda o consumo real de tokens, latência e custo calculado em USD/BRL por requisição.
export const aiUsageLogs = pgTable("ai_usage_logs", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  feature: text("feature").notNull(), // 'sdr_agent' | 'conversation_audit' | 'sla_advisor' | 'supervisor_chat' | 'call_transcription' | 'knowledge_rag'
  model: text("model").notNull(),     // 'gemini-2.5-pro' | 'gemini-1.5-flash' | etc.
  
  promptTokens: integer("prompt_tokens").default(0).notNull(),
  completionTokens: integer("completion_tokens").default(0).notNull(),
  totalTokens: integer("total_tokens").default(0).notNull(),
  
  costUsd: text("cost_usd").notNull(), // Decimal em USD string (ex: "0.002345")
  costBrl: text("cost_brl").notNull(), // Decimal em BRL string (ex: "0.013132")
  latencyMs: integer("latency_ms").default(0).notNull(),
  
  status: text("status").default("success").notNull(), // 'success' | 'error'
  errorMessage: text("error_message"),
  metadata: jsonb("metadata").default({}).notNull(),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 24. PUSH SUBSCRIPTIONS (Dispositivos Móveis para Notificações Web Push) ──
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  operatorId: text("operator_id").references(() => operators.id, { onDelete: "cascade" }).notNull(),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 25. VOICE CALLS (Módulo de Voz & Ligações Twilio/Valentina) ──────────────
export const voiceCalls = pgTable("voice_calls", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  callSid: text("call_sid").notNull().unique(),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  fromNumber: text("from_number").notNull(),
  toNumber: text("to_number").notNull(),
  direction: text("direction").default("inbound").notNull(), // 'inbound' | 'outbound'
  status: text("status").default("active").notNull(), // 'active' | 'completed' | 'failed' | 'no-answer'
  startedAt: timestamp("started_at").defaultNow().notNull(),
  endedAt: timestamp("ended_at"),
  durationSeconds: integer("duration_seconds").default(0).notNull(),
  sentiment: text("sentiment").default("neutral"), // 'positive' | 'neutral' | 'negative'
  summary: text("summary"),
  extractedInfo: jsonb("extracted_info").default({}).notNull(), // { nome, empresa, interesse, objecoes, proximo_passo }
  campaignId: text("campaign_id"), // Referência opcional para voiceCampaigns
  transcriptDone: boolean("transcript_done").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const voiceCallMessages = pgTable("voice_call_messages", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  callId: text("call_id").references(() => voiceCalls.id, { onDelete: "cascade" }).notNull(),
  role: text("role").notNull(), // 'user' | 'assistant'
  content: text("content").notNull(),
  timestamp: timestamp("timestamp").defaultNow().notNull(),
});

export const voiceCampaigns = pgTable("voice_campaigns", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),
  status: text("status").default("draft").notNull(), // 'draft' | 'running' | 'paused' | 'completed' | 'cancelled'
  totalLeads: integer("total_leads").default(0).notNull(),
  calledLeads: integer("called_leads").default(0).notNull(),
  qualifiedLeads: integer("qualified_leads").default(0).notNull(),
  intervalSeconds: integer("interval_seconds").default(30).notNull(),
  maxAttempts: integer("max_attempts").default(2).notNull(),
  objectiveId: text("objective_id"), // FK lógica para voice_objectives (sem constraint para evitar ordem circular)
  startedAt: timestamp("started_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ─── 26. VOICE OBJECTIVES (Objetivos configuráveis da Valentina) ───────────────
export const voiceObjectives = pgTable("voice_objectives", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(),                    // Ex: "Valentina NPS"
  description: text("description"),               // Descrição interna para o operador
  emoji: text("emoji").default("🎯"),             // Ícone visual do objetivo
  prompt: text("prompt").notNull(),               // System prompt completo que substitui o padrão
  collectFields: jsonb("collect_fields").default([]).notNull(),
  // [{ key: "rating", label: "Nota 1-10", type: "number"|"text"|"boolean", required: boolean }]
  actions: jsonb("actions").default([]).notNull(),
  // ["collect_nps", "create_rd_deal", "send_whatsapp_catalog", "schedule_callback", "enrich_cnpj"]
  isActive: boolean("is_active").default(true).notNull(),
  isTemplate: boolean("is_template").default(false).notNull(), // templates pré-definidos do sistema
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const voiceCampaignLeads = pgTable("voice_campaign_leads", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  campaignId: text("campaign_id").references(() => voiceCampaigns.id, { onDelete: "cascade" }).notNull(),
  name: text("name"),
  phone: text("phone").notNull(),
  company: text("company"),
  productInterest: text("product_interest"),
  notes: text("notes"),
  status: text("status").default("pending").notNull(), // 'pending' | 'calling' | 'done' | 'no-answer' | 'failed'
  attempts: integer("attempts").default(0).notNull(),
  callId: text("call_id").references(() => voiceCalls.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const voiceAgenda = pgTable("voice_agenda", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }).notNull(),
  clientName: text("client_name").notNull(),
  clientPhone: text("client_phone").notNull(),
  company: text("company"),
  scheduledAt: timestamp("scheduled_at").notNull(),
  type: text("type").default("follow_up").notNull(), // 'follow_up' | 'customer_request' | 'excel_list' | 'sdr_outreach'
  status: text("status").default("pending").notNull(), // 'pending' | 'completed' | 'rescheduled' | 'cancelled' | 'no_answer'
  priority: text("priority").default("normal").notNull(), // 'low' | 'normal' | 'high' | 'urgent'
  notes: text("notes"),
  campaignName: text("campaign_name"),
  assignedAgent: text("assigned_agent").default("Valentina").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ─── Tipos Derivados (Inferidos) ──────────────────────────────────────────────
export type Tenant = typeof tenants.$inferSelect;
export type ChannelConfig = typeof channelConfigs.$inferSelect;
export type Operator = typeof operators.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type QuickResponse = typeof quickResponses.$inferSelect;
export type MediaFile = typeof mediaFiles.$inferSelect;
export type OperatorTemplate = typeof operatorTemplates.$inferSelect;

// ── Novos tipos do Gestor de I.A. ──
export type ResponseTimeLog = typeof responseTimeLogs.$inferSelect;
export type AiConversationAudit = typeof aiConversationAudits.$inferSelect;
export type OperatorDailyMetrics = typeof operatorDailyMetrics.$inferSelect;
export type AiReport = typeof aiReports.$inferSelect;
export type AiReportVersion = typeof aiReportVersions.$inferSelect;
export type AiReportFeedback = typeof aiReportFeedback.$inferSelect;
export type CallSession = typeof callSessions.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type AiUsageLog = typeof aiUsageLogs.$inferSelect;

// ── Tipos da Valentina (Agentes I.A. & Base de Conhecimento) ──
export type AgentConfig = typeof agentConfigs.$inferSelect;
export type AgentFlowState = typeof agentFlowStates.$inferSelect;
export type RoundRobinState = typeof roundRobinState.$inferSelect;
export type InternalMessage = typeof internalMessages.$inferSelect;
export type KnowledgeFolder = typeof knowledgeFolders.$inferSelect;
export type KnowledgeFileRecord = typeof knowledgeFiles.$inferSelect;
export type PushSubscription = typeof pushSubscriptions.$inferSelect;

// ── Tipos de Voz (Ligações & Campanhas & Agenda) ──
export type VoiceCall = typeof voiceCalls.$inferSelect;
export type VoiceCallMessage = typeof voiceCallMessages.$inferSelect;
export type VoiceCampaign = typeof voiceCampaigns.$inferSelect;
export type VoiceCampaignLead = typeof voiceCampaignLeads.$inferSelect;
export type VoiceAgenda = typeof voiceAgenda.$inferSelect;
export type VoiceObjective = typeof voiceObjectives.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════════
// 🌐 LIVE CHAT DO SITE (valem-widget) — Módulo Web Chat
// Todas as tabelas têm tenantId NOT NULL — isolamento multi-tenant obrigatório.
// ═══════════════════════════════════════════════════════════════════════════

// ─── LC-1. VISITANTES ───────────────────────────────────────────────────────
// Um visitante é criado por cookie (cookieId) ao abrir o widget no site.
export const lcVisitors = pgTable("lc_visitors", {
  id:           text("id").primaryKey(),
  tenantId:     text("tenant_id").notNull(),              // sempre "valem" por enquanto
  cookieId:     text("cookie_id").notNull(),              // fingerprint do browser (localStorage)
  sessionStart: timestamp("session_start").defaultNow().notNull(),
  lastSeenAt:   timestamp("last_seen_at").defaultNow().notNull(),

  // Dados coletados pela Valentina durante o atendimento
  name:         text("name"),
  company:      text("company"),
  cnpj:         text("cnpj"),
  phone:        text("phone"),
  email:        text("email"),
  productInterest: text("product_interest"),
  quantityInterest: text("quantity_interest"),

  // Classificação
  intentScore:    integer("intent_score").default(0).notNull(),       // 0–100
  pipelineStage:  text("pipeline_stage").default("novo").notNull(),   // novo | qualificando | atacado_qualificado | varejo_checkout | bridge_enviado | finalizado
  temperature:    text("temperature").default("frio").notNull(),      // frio | morno | quente

  // URL atual no site
  currentUrl:   text("current_url"),
  currentTitle: text("current_title"),

  // Metadados de origem
  referrer:     text("referrer"),
  userAgent:    text("user_agent"),
  ipAddress:    text("ip_address"),
});

// ─── LC-2. CHATS (sessões de atendimento) ───────────────────────────────────
// Um visitante pode ter vários chats (um por visita ao site).
export const lcChats = pgTable("lc_chats", {
  id:          text("id").primaryKey(),
  tenantId:    text("tenant_id").notNull(),
  visitorId:   text("visitor_id").notNull(),              // FK → lcVisitors.id
  channel:     text("channel").default("livechat").notNull(), // sempre 'livechat'
  status:      text("status").default("active").notNull(), // active | operator_took_over | bridge_sent | closed
  operatorId:  text("operator_id"),                        // null = Valentina atendendo; preenchido = operador assumiu
  startedAt:   timestamp("started_at").defaultNow().notNull(),
  closedAt:    timestamp("closed_at"),
  outcome:     text("outcome"),                            // null | bridge_whatsapp | checkout | abandoned | resolved
  // Bridge WhatsApp: quando a Valentina inicia conversa no WhatsApp
  waConversationId: text("wa_conversation_id"),            // ID da conversa no sistema WhatsApp (se bridge feito)
});

// ─── LC-3. MENSAGENS ────────────────────────────────────────────────────────
export const lcMessages = pgTable("lc_messages", {
  id:          text("id").primaryKey(),
  tenantId:    text("tenant_id").notNull(),
  chatId:      text("chat_id").notNull(),                  // FK → lcChats.id
  sender:      text("sender").notNull(),                   // 'visitor' | 'ai' | 'operator' | 'system'
  content:     text("content").notNull(),
  contentType: text("content_type").default("text").notNull(), // text | audio | image | document | tray_product | bridge_card | system
  // Para mídias
  mediaUrl:    text("media_url"),
  mediaType:   text("media_type"),
  fileName:    text("file_name"),
  // Para card de produto Tray (embed na mensagem)
  trayProductData: jsonb("tray_product_data"),             // { id, name, price, imageUrl, productUrl }
  // Citação / resposta a mensagem anterior no widget do site
  quotedMessageId: text("quoted_message_id"),
  quotedMessageSender: text("quoted_message_sender"),
  quotedMessageContent: text("quoted_message_content"),
  sentAt:      timestamp("sent_at").defaultNow().notNull(),
});

// ─── LC-4. PAGEVIEWS (trilha de navegação do visitante) ─────────────────────
export const lcPageviews = pgTable("lc_pageviews", {
  id:          text("id").primaryKey(),
  tenantId:    text("tenant_id").notNull(),
  visitorId:   text("visitor_id").notNull(),
  url:         text("url").notNull(),
  title:       text("title"),
  timeOnPage:  integer("time_on_page_sec").default(0),     // segundos na página
  scrollDepth: integer("scroll_depth_pct").default(0),     // 0–100%
  visitedAt:   timestamp("visited_at").defaultNow().notNull(),
});

// ─── LC-5. CLICK EVENTS ─────────────────────────────────────────────────────
export const lcClickEvents = pgTable("lc_click_events", {
  id:          text("id").primaryKey(),
  tenantId:    text("tenant_id").notNull(),
  visitorId:   text("visitor_id").notNull(),
  eventType:   text("event_type").notNull(),               // widget_open | whatsapp_click | add_to_cart | product_view | chat_sent
  eventData:   jsonb("event_data"),                        // dados extras do evento
  occurredAt:  timestamp("occurred_at").defaultNow().notNull(),
});

// ─── LC-6. TRAY CONFIG (tokens OAuth por tenant) ────────────────────────────
// Guarda as credenciais de autenticação Tray Commerce por tenant.
// Nunca expor consumer_secret no frontend — somente via API com autenticação.
export const lcTrayConfig = pgTable("lc_tray_config", {
  id:               text("id").primaryKey(),
  tenantId:         text("tenant_id").notNull().unique(),  // 1 config por tenant
  apiAddress:       text("api_address").notNull(),         // ex: https://valemvalvulas.corpsuite.com.br/web_api
  consumerKey:      text("consumer_key"),
  consumerSecret:   text("consumer_secret"),
  accessToken:      text("access_token"),
  refreshToken:     text("refresh_token"),
  accessTokenExpiresAt:  timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  // Configurações de comportamento do widget
  proactiveMessage: text("proactive_message").default("Olá! Posso te ajudar com informações sobre nossos produtos?"),
  proactiveDelaySec: integer("proactive_delay_sec").default(60),
  sessionTtlHours:  integer("session_ttl_hours").default(4),
  attackQualifyScore: integer("attack_qualify_score").default(70), // score mínimo p/ oferecer bridge WhatsApp
  updatedAt:        timestamp("updated_at").defaultNow().notNull(),
});

// ── Tipos LC ──
export type LcVisitor      = typeof lcVisitors.$inferSelect;
export type LcChat         = typeof lcChats.$inferSelect;
export type LcMessage      = typeof lcMessages.$inferSelect;
export type LcPageview     = typeof lcPageviews.$inferSelect;
export type LcClickEvent   = typeof lcClickEvents.$inferSelect;
export type LcTrayConfig   = typeof lcTrayConfig.$inferSelect;

// ── Tipos do Módulo Conversas + CRM ──
export type CrmAccount               = typeof crmAccounts.$inferSelect;
export type CrmContactAccountHistory = typeof crmContactAccountHistory.$inferSelect;
export type CrmAccountConversation   = typeof crmAccountConversations.$inferSelect;
export type CrmPipeline              = typeof crmPipelines.$inferSelect;
export type CrmStage                 = typeof crmStages.$inferSelect;
export type CrmDeal                  = typeof crmDeals.$inferSelect;
export type CrmDealContact           = typeof crmDealContacts.$inferSelect;
export type CrmConversationDeal      = typeof crmConversationDeals.$inferSelect;
export type CrmDealActivity          = typeof crmDealActivities.$inferSelect;
export type CrmActivityMessage       = typeof crmActivityMessages.$inferSelect;
export type CrmDealEvent             = typeof crmDealEvents.$inferSelect;
export type CrmProduct               = typeof crmProducts.$inferSelect;
export type CrmDealProduct           = typeof crmDealProducts.$inferSelect;
export type CrmProposal              = typeof crmProposals.$inferSelect;
export type CrmDealFile              = typeof crmDealFiles.$inferSelect;
export type CrmDealFileChunk         = typeof crmDealFileChunks.$inferSelect;
export type NewCrmDealFileChunk      = typeof crmDealFileChunks.$inferInsert;
export type CrmDealQuestionnaire     = typeof crmDealQuestionnaires.$inferSelect;
export type CrmDealEmail             = typeof crmDealEmails.$inferSelect;

// ─── 27. OPERATOR ONBOARDING (Wizard Guiado do Fagner / Valentina) ────────────
export const operatorOnboarding = pgTable(
  "operator_onboarding",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    operatorId: text("operator_id")
      .references(() => operators.id, { onDelete: "cascade" })
      .notNull(),
    tourKey: text("tour_key").default("operator_fagner_v1").notNull(),
    contentVersion: integer("content_version").default(1).notNull(),
    runId: text("run_id").notNull(),
    status: text("status").default("not_started").notNull(), // 'not_started' | 'in_progress' | 'paused' | 'completed'
    currentStepId: text("current_step_id"),
    visitedStepIds: jsonb("visited_step_ids").$type<string[]>().default([]).notNull(),
    completedStepIds: jsonb("completed_step_ids").$type<string[]>().default([]).notNull(),
    unavailableSteps: jsonb("unavailable_steps")
      .$type<Array<{ stepId: string; reason: string; recordedAt: string }>>()
      .default([])
      .notNull(),
    startedAt: timestamp("started_at"),
    pausedAt: timestamp("paused_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    completedAt: timestamp("completed_at"),
    lastCompletedVersion: integer("last_completed_version"),
    lastCompletedAt: timestamp("last_completed_at"),
    deferredUntil: timestamp("deferred_until"),
    revision: integer("revision").default(1).notNull(),
  },
  (table) => [
    uniqueIndex("idx_operator_onboarding_tenant_operator_tour").on(
      table.tenantId,
      table.operatorId,
      table.tourKey,
    ),
    index("idx_operator_onboarding_tenant_status").on(
      table.tenantId,
      table.status,
    ),
  ],
);

export type OperatorOnboarding = typeof operatorOnboarding.$inferSelect;

// ─── 28. AUDITORIA MKT (Atribuição RD × WhatsApp & Classificação CWR) ─────────
export const marketingAuditSettings = pgTable("marketing_audit_settings", {
  tenantId: text("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").default(false).notNull(),
  attributionEnabled: boolean("attribution_enabled").default(true).notNull(),
  attributionAutoMerge: boolean("attribution_auto_merge").default(true).notNull(),
  windowBeforeSeconds: integer("window_before_seconds").default(30).notNull(),
  windowAfterSeconds: integer("window_after_seconds").default(180).notNull(),
  delayedRdLookbackMinutes: integer("delayed_rd_lookback_minutes").default(60).notNull(),
  cwrClassificationEnabled: boolean("cwr_classification_enabled").default(true).notNull(),
  cwrConfidenceThreshold: real("cwr_confidence_threshold").default(0.85).notNull(),
  triggerOnValueChange: boolean("trigger_on_value_change").default(true).notNull(),
  triggerOnProductsChange: boolean("trigger_on_products_change").default(true).notNull(),
  triggerOnOwnerChange: boolean("trigger_on_owner_change").default(true).notNull(),
  triggerOnDealWon: boolean("trigger_on_deal_won").default(true).notNull(),
  reevalDebounceSeconds: integer("reeval_debounce_seconds").default(20).notNull(),
  bulkIgnoreThreshold: integer("bulk_ignore_threshold").default(10).notNull(),
  cwrPipelineId: text("cwr_pipeline_id"),
  semiPersonnaliteFieldId: text("semi_personnalite_field_id"),
  machineInterestFieldId: text("machine_interest_field_id"),
  updatedBy: text("updated_by"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const marketingPhraseDeparaRules = pgTable(
  "marketing_phrase_depara_rules",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    phrase: text("phrase").notNull(),
    normalizedPhrase: text("normalized_phrase").notNull(),
    ruleType: text("rule_type").default("rd_conversion").notNull(), // 'rd_conversion' | 'fixed_source'
    primaryCampaign: text("primary_campaign").notNull(),
    secondaryCampaign: text("secondary_campaign"),
    rdFlowIds: jsonb("rd_flow_ids").$type<string[]>().default([]).notNull(),
    fixedSource: text("fixed_source"),
    ambiguousRequiresReview: boolean("ambiguous_requires_review").default(false).notNull(),
    priority: integer("priority").default(100).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantEnabledPriorityIdx: index("idx_mkt_phrase_depara_tenant_enabled_priority").on(
      table.tenantId,
      table.enabled,
      table.priority,
    ),
  }),
);

export const rdMarketingConversionCaptures = pgTable(
  "rd_marketing_conversion_captures",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    eventId: text("event_id"),
    flowId: text("flow_id").notNull(),
    flowName: text("flow_name"),
    contactId: text("contact_id"),
    dealId: text("deal_id"),
    phone: text("phone"),
    phoneIdentity: text("phone_identity"),
    ddd: text("ddd"),
    leadName: text("lead_name"),
    normalizedName: text("normalized_name"),
    email: text("email"),
    conversionOccurredAt: timestamp("conversion_occurred_at").notNull(),
    conversionTimestampSource: text("conversion_timestamp_source").default("payload").notNull(),
    webhookReceivedAt: timestamp("webhook_received_at").defaultNow().notNull(),
    source: text("source"),
    campaign: text("campaign"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    utmContent: text("utm_content"),
    utmTerm: text("utm_term"),
    clickId: text("click_id"),
    landingPage: text("landing_page"),
    matchStatus: text("match_status").default("unmatched").notNull(), // 'unmatched' | 'auto_merged' | 'manual_merged' | 'ambiguous' | 'expired'
    matchedConversationId: text("matched_conversation_id"),
    matchedAuditId: text("matched_audit_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantFlowDddOccurredIdx: index("idx_rd_conv_captures_tenant_flow_ddd_occurred").on(
      table.tenantId,
      table.flowId,
      table.ddd,
      table.conversionOccurredAt.desc(),
    ),
    tenantDealIdx: index("idx_rd_conv_captures_tenant_deal").on(table.tenantId, table.dealId),
    tenantEventIdx: index("idx_rd_conv_captures_tenant_event").on(table.tenantId, table.eventId),
  }),
);

export const waInboundPhraseCaptures = pgTable(
  "wa_inbound_phrase_captures",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    conversationId: text("conversation_id").notNull(),
    contactId: text("contact_id").notNull(),
    messageId: text("message_id"),
    phone: text("phone"),
    ddd: text("ddd"),
    pushName: text("push_name"),
    normalizedPushName: text("normalized_push_name"),
    rawText: text("raw_text").notNull(),
    matchedRuleId: text("matched_rule_id"),
    candidateFlowIds: jsonb("candidate_flow_ids").$type<string[]>().default([]).notNull(),
    messageOccurredAt: timestamp("message_occurred_at").notNull(),
    matchStatus: text("match_status").default("unmatched").notNull(), // 'unmatched' | 'auto_merged' | 'manual_merged' | 'fixed_applied' | 'phrase_only' | 'ambiguous'
    matchedCaptureId: text("matched_capture_id"),
    matchedAuditId: text("matched_audit_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantDddOccurredIdx: index("idx_wa_phrase_captures_tenant_ddd_occurred").on(
      table.tenantId,
      table.ddd,
      table.messageOccurredAt.desc(),
    ),
    tenantConvIdx: index("idx_wa_phrase_captures_tenant_conv").on(
      table.tenantId,
      table.conversationId,
    ),
  }),
);

export const marketingAttributionAudits = pgTable(
  "marketing_attribution_audits",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    status: text("status").notNull(), // 'auto_merged' | 'fixed_source_applied' | 'phrase_only_applied' | 'pending_review' | 'approved' | 'rejected' | 'no_rd_match'
    direction: text("direction").notNull(), // 'wa_to_rd' | 'rd_to_wa' | 'fixed_rule' | 'backfill'
    confidenceScore: real("confidence_score"),
    matchSignals: jsonb("match_signals").$type<Record<string, unknown>>().default({}).notNull(),
    candidateCaptures: jsonb("candidate_captures").$type<Array<Record<string, unknown>>>().default([]).notNull(),
    ruleId: text("rule_id"),
    waCaptureId: text("wa_capture_id"),
    rdCaptureId: text("rd_capture_id"),
    conversationId: text("conversation_id"),
    winnerContactId: text("winner_contact_id"),
    loserContactId: text("loser_contact_id"),
    winnerDealId: text("winner_deal_id"),
    loserDealId: text("loser_deal_id"),
    beforeSnapshot: jsonb("before_snapshot").$type<Record<string, unknown> | null>(),
    afterSnapshot: jsonb("after_snapshot").$type<Record<string, unknown> | null>(),
    appliedAttribution: jsonb("applied_attribution").$type<Record<string, unknown> | null>(),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at"),
    reviewNote: text("review_note"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantStatusCreatedIdx: index("idx_mkt_attr_audits_tenant_status_created").on(
      table.tenantId,
      table.status,
      table.createdAt.desc(),
    ),
    tenantWinnerDealIdx: index("idx_mkt_attr_audits_tenant_winner_deal").on(
      table.tenantId,
      table.winnerDealId,
    ),
  }),
);

export const marketingDealClassificationState = pgTable(
  "marketing_deal_classification_state",
  {
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    dealId: text("deal_id").notNull(),
    manualLocked: boolean("manual_locked").default(false).notNull(),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at"),
    lockReason: text("lock_reason"),
    lastClassifiedAt: timestamp("last_classified_at"),
    lastTrigger: text("last_trigger"),
    lastConfidence: real("last_confidence"),
    lastCatalogMachineId: text("last_catalog_machine_id"),
    pendingTriggers: jsonb("pending_triggers").$type<string[]>().default([]).notNull(),
    nextReevalAt: timestamp("next_reeval_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.tenantId, table.dealId] }),
    tenantReevalIdx: index("idx_mkt_deal_class_state_tenant_reeval")
      .on(table.tenantId, table.nextReevalAt)
      .where(sql`${table.nextReevalAt} IS NOT NULL`),
  }),
);

export const marketingCwrClassificationAudits = pgTable(
  "marketing_cwr_classification_audits",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    dealId: text("deal_id").notNull(),
    conversationId: text("conversation_id"),
    triggerType: text("trigger_type").notNull(), // 'hitl_auto' | 'sdr_edit' | 'value_changed' | 'products_changed' | 'owner_changed' | 'deal_won' | 'backfill' | 'manual_override' | 'manual_reeval'
    status: text("status").notNull(), // 'applied' | 'pending_review' | 'approved' | 'rejected' | 'skipped_locked' | 'unchanged'
    previousLine: text("previous_line"),
    newLine: text("new_line"),
    previousMachine: text("previous_machine"),
    newMachine: text("new_machine"),
    catalogMachineId: text("catalog_machine_id"),
    confidence: real("confidence"),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().default({}).notNull(),
    rationale: text("rationale"),
    aiModel: text("ai_model"),
    aiTokensIn: integer("ai_tokens_in"),
    aiTokensOut: integer("ai_tokens_out"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at"),
    reviewNote: text("review_note"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantStatusCreatedIdx: index("idx_mkt_cwr_audits_tenant_status_created").on(
      table.tenantId,
      table.status,
      table.createdAt.desc(),
    ),
    tenantDealCreatedIdx: index("idx_mkt_cwr_audits_tenant_deal_created").on(
      table.tenantId,
      table.dealId,
      table.createdAt.desc(),
    ),
  }),
);

export const marketingBackfillJobs = pgTable(
  "marketing_backfill_jobs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    jobType: text("job_type").notNull(), // 'cwr_classification' | 'rd_wa_attribution'
    mode: text("mode").default("dry_run").notNull(), // 'dry_run' | 'apply'
    status: text("status").default("pending").notNull(), // 'pending' | 'running' | 'ready_to_apply' | 'paused' | 'completed' | 'failed' | 'cancelled'
    filters: jsonb("filters").$type<Record<string, unknown>>().default({}).notNull(),
    totalCandidates: integer("total_candidates").default(0).notNull(),
    processedCount: integer("processed_count").default(0).notNull(),
    deterministicCount: integer("deterministic_count").default(0).notNull(),
    aiCount: integer("ai_count").default(0).notNull(),
    autoAppliedCount: integer("auto_applied_count").default(0).notNull(),
    reviewQueuedCount: integer("review_queued_count").default(0).notNull(),
    skippedCount: integer("skipped_count").default(0).notNull(),
    errorCount: integer("error_count").default(0).notNull(),
    estimatedCostUsd: real("estimated_cost_usd").default(0).notNull(),
    actualCostUsd: real("actual_cost_usd").default(0).notNull(),
    cursorDealId: text("cursor_deal_id"),
    lastError: text("last_error"),
    createdBy: text("created_by"),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    tenantStatusCreatedIdx: index("idx_mkt_backfill_jobs_tenant_status_created").on(
      table.tenantId,
      table.status,
      table.createdAt.desc(),
    ),
  }),
);

export const marketingBackfillJobItems = pgTable(
  "marketing_backfill_job_items",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id")
      .references(() => marketingBackfillJobs.id, { onDelete: "cascade" })
      .notNull(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    dealId: text("deal_id").notNull(),
    conversationId: text("conversation_id"),
    dealTitle: text("deal_title"),
    status: text("status").notNull(), // 'preview' | 'applied' | 'pending_review' | 'skipped' | 'error'
    method: text("method"), // 'deterministic_product' | 'deterministic_black' | 'deterministic_phrase' | 'vertex_ai' | 'none'
    confidence: real("confidence"),
    beforeData: jsonb("before_data").$type<Record<string, unknown> | null>(),
    proposedData: jsonb("proposed_data").$type<Record<string, unknown> | null>(),
    rationale: text("rationale"),
    requiresApproval: boolean("requires_approval").default(false).notNull(),
    approved: boolean("approved"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    jobStatusIdx: index("idx_mkt_backfill_items_job_status").on(table.jobId, table.status),
    tenantDealIdx: index("idx_mkt_backfill_items_tenant_deal").on(table.tenantId, table.dealId),
  }),
);

// ── Tipos da Auditoria MKT ──
export type MarketingAuditSettings = typeof marketingAuditSettings.$inferSelect;
export type NewMarketingAuditSettings = typeof marketingAuditSettings.$inferInsert;
export type MarketingPhraseDeparaRule = typeof marketingPhraseDeparaRules.$inferSelect;
export type NewMarketingPhraseDeparaRule = typeof marketingPhraseDeparaRules.$inferInsert;
export type RdMarketingConversionCapture = typeof rdMarketingConversionCaptures.$inferSelect;
export type NewRdMarketingConversionCapture = typeof rdMarketingConversionCaptures.$inferInsert;
export type WaInboundPhraseCapture = typeof waInboundPhraseCaptures.$inferSelect;
export type NewWaInboundPhraseCapture = typeof waInboundPhraseCaptures.$inferInsert;
export type MarketingAttributionAudit = typeof marketingAttributionAudits.$inferSelect;
export type NewMarketingAttributionAudit = typeof marketingAttributionAudits.$inferInsert;
export type MarketingDealClassificationState = typeof marketingDealClassificationState.$inferSelect;
export type NewMarketingDealClassificationState = typeof marketingDealClassificationState.$inferInsert;
export type MarketingCwrClassificationAudit = typeof marketingCwrClassificationAudits.$inferSelect;
export type NewMarketingCwrClassificationAudit = typeof marketingCwrClassificationAudits.$inferInsert;
export type MarketingBackfillJob = typeof marketingBackfillJobs.$inferSelect;
export type NewMarketingBackfillJob = typeof marketingBackfillJobs.$inferInsert;
export type MarketingBackfillJobItem = typeof marketingBackfillJobItems.$inferSelect;
export type NewMarketingBackfillJobItem = typeof marketingBackfillJobItems.$inferInsert;


