import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { runtimeSingleton } from "../lib/runtime-singleton";

function resolveConnectionString(): string {
  // Em ambiente de teste (NODE_ENV=test ou IS_TEST=true), TEST_DATABASE_URL tem precedência absoluta
  const isTest = process.env.NODE_ENV === "test" || process.env.IS_TEST === "true";
  if (isTest && process.env.TEST_DATABASE_URL) {
    return process.env.TEST_DATABASE_URL;
  }
  return process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/valemchat";
}

const connectionString = resolveConnectionString();
const isLocalDatabase = ["localhost", "127.0.0.1", "::1"].includes(new URL(connectionString).hostname);

const isCloud = connectionString.includes("railway") || connectionString.includes("neon") || connectionString.includes("supabase") || connectionString.includes("render") || process.env.NODE_ENV === "production";

export function resolveDbPoolMax(raw = process.env.DB_POOL_MAX): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 25;
  return Math.max(5, Math.min(50, Math.floor(parsed)));
}

export const DB_POOL_MAX = resolveDbPoolMax();

const activePostgresPools = runtimeSingleton<Map<string, postgres.Sql>>(
  "PostgresActivePools",
  () => new Map<string, postgres.Sql>(),
);

const poolKey = `PostgresClient:${connectionString}`;

// Client do PostgreSQL compartilhado via runtimeSingleton entre chunks Nitro (_chunks) e SSR (_ssr)
// Evita abertura de dois pools paralelos (25 + 25 = 50 conexões) no mesmo processo Node.
export const client = runtimeSingleton<postgres.Sql>(poolKey, () => {
  const pool = postgres(connectionString, {
    max: DB_POOL_MAX,
    idle_timeout: 20,
    connect_timeout: 15,
    prepare: false,
    ssl: isCloud && !isLocalDatabase ? { rejectUnauthorized: false } : false,
  });
  activePostgresPools.set(poolKey, pool);
  return pool;
});

activePostgresPools.set(poolKey, client);

/**
 * Encerra graciosamente todos os pools PostgreSQL ativos no processo.
 * Aguarda queries/transações em andamento (até timeoutSeconds) e envia Terminate + TLS close_notify.
 */
export async function closeDatabasePools(timeoutSeconds = 4): Promise<number> {
  const entries = Array.from(activePostgresPools.entries());
  activePostgresPools.clear();
  if (entries.length === 0) return 0;

  let closedCount = 0;
  await Promise.allSettled(
    entries.map(async ([, pool]) => {
      try {
        await pool.end({ timeout: timeoutSeconds });
        closedCount += 1;
      } catch (err) {
        console.warn(
          "[db] Aviso ao encerrar pool PostgreSQL:",
          err instanceof Error ? err.message : String(err ?? ""),
        );
      }
    }),
  );
  return closedCount;
}

export const db = drizzle(client, { schema });

/**
 * Retorna a string de conexão ativa (com credenciais mascaradas para logs)
 */
export function getActiveDatabaseInfo(): { urlMasked: string; isCloud: boolean } {
  const masked = connectionString.replace(/:([^:@]+)@/, ":****@");
  return { urlMasked: masked, isCloud };
}

/**
 * Retorna o nome da base de dados ativa no PostgreSQL
 */
export async function getDatabaseName(): Promise<string> {
  const [row] = await client`SELECT current_database() as db_name`;
  return (row as any)?.db_name || "";
}

/**
 * Validação mandatória de isolamento para suítes de teste.
 * Garante que a conexão do sistema está comprovadamente ligada a um banco de teste
 * e impede qualquer escrita em bases operacionais/produção.
 */
export async function assertTestDatabaseIsolation(): Promise<{ databaseName: string; serverIp: string }> {
  const [row] = await client`SELECT current_database() as db_name, inet_server_addr()::text as server_ip`;
  const dbName = ((row as any)?.db_name || "").toLowerCase();
  const serverIp = (row as any)?.server_ip || "local";

  if (!dbName.includes("test")) {
    throw new Error(
      `🛑 VIOLAÇÃO GRAVE DE ISOLAMENTO: O banco conectado '${dbName}' NÃO contém 'test' no nome! Execução abortada imediatamente.`
    );
  }

  if (dbName === "valemchat" || dbName === "postgres" || dbName.includes("railway") || dbName.includes("prod")) {
    throw new Error(
      `🛑 VIOLAÇÃO GRAVE DE ISOLAMENTO: Tentativa de execução de testes contra a base operacional '${dbName}'! Execução abortada imediatamente.`
    );
  }

  return { databaseName: dbName, serverIp };
}

// ── Verificação de Compatibilidade de Schema (Execução Controlada) ───────────
// Não executa DDL silenciosamente na importação do módulo.
// Deve ser invocado explicitamente na inicialização do servidor ou pelo runner de migrações.
export async function verifyDatabaseCompatibility(): Promise<void> {
  const setupClient = postgres(connectionString, {
    max: 1,
    prepare: false,
    ssl: isCloud && !isLocalDatabase ? { rejectUnauthorized: false } : false,
  });

  try {
    await setupClient.unsafe(`
      CREATE TABLE IF NOT EXISTS response_time_logs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        operator_id TEXT,
        contact_id TEXT,
        client_message_id TEXT NOT NULL,
        client_message_at TIMESTAMP NOT NULL,
        agent_response_id TEXT,
        agent_response_at TIMESTAMP,
        response_time_seconds INTEGER,
        is_overdue BOOLEAN NOT NULL DEFAULT FALSE,
        overdue_threshold_seconds INTEGER NOT NULL DEFAULT 900,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      ALTER TABLE response_time_logs ADD COLUMN IF NOT EXISTS contact_id TEXT;
      ALTER TABLE response_time_logs ADD COLUMN IF NOT EXISTS agent_response_id TEXT;
      ALTER TABLE response_time_logs ADD COLUMN IF NOT EXISTS agent_response_at TIMESTAMP;
      ALTER TABLE response_time_logs ADD COLUMN IF NOT EXISTS response_time_seconds INTEGER;
      ALTER TABLE response_time_logs ADD COLUMN IF NOT EXISTS overdue_threshold_seconds INTEGER NOT NULL DEFAULT 900;
      ALTER TABLE response_time_logs ADD COLUMN IF NOT EXISTS overdue_notified_at TIMESTAMP;

      CREATE TABLE IF NOT EXISTS ai_conversation_audits (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        operator_id TEXT,
        contact_name TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        performance_score INTEGER,
        client_sentiment TEXT,
        had_long_response_gap BOOLEAN DEFAULT FALSE,
        had_missed_objection BOOLEAN DEFAULT FALSE,
        had_rude_language BOOLEAN DEFAULT FALSE,
        had_no_follow_up BOOLEAN DEFAULT FALSE,
        summary TEXT,
        strengths TEXT,
        weaknesses TEXT,
        actionable_insight TEXT,
        raw_ai_response JSONB,
        error_message TEXT,
        audited_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS contact_name TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS performance_score INTEGER;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS client_sentiment TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS had_long_response_gap BOOLEAN DEFAULT FALSE;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS had_missed_objection BOOLEAN DEFAULT FALSE;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS had_rude_language BOOLEAN DEFAULT FALSE;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS had_no_follow_up BOOLEAN DEFAULT FALSE;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS summary TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS strengths TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS weaknesses TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS actionable_insight TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS raw_ai_response JSONB;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS error_message TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS audited_at TIMESTAMP;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';

      CREATE TABLE IF NOT EXISTS operator_daily_metrics (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        operator_id TEXT NOT NULL,
        operator_name TEXT NOT NULL,
        date TEXT NOT NULL,
        total_conversations INTEGER NOT NULL DEFAULT 0,
        avg_response_time_seconds INTEGER,
        avg_performance_score INTEGER,
        overdue_count INTEGER NOT NULL DEFAULT 0,
        neutral_count INTEGER NOT NULL DEFAULT 0,
        frustrated_count INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      ALTER TABLE operator_daily_metrics ADD COLUMN IF NOT EXISTS avg_response_time_seconds INTEGER;
      ALTER TABLE operator_daily_metrics ADD COLUMN IF NOT EXISTS max_response_time_seconds INTEGER;
      ALTER TABLE operator_daily_metrics ADD COLUMN IF NOT EXISTS avg_performance_score INTEGER;
      ALTER TABLE operator_daily_metrics ADD COLUMN IF NOT EXISTS satisfied_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE operator_daily_metrics ADD COLUMN IF NOT EXISTS neutral_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE operator_daily_metrics ADD COLUMN IF NOT EXISTS frustrated_count INTEGER NOT NULL DEFAULT 0;

      ALTER TABLE operators ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'disponivel';
      ALTER TABLE operators ADD COLUMN IF NOT EXISTS avatar TEXT;
      ALTER TABLE operators ADD COLUMN IF NOT EXISTS is_online BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE operators ADD COLUMN IF NOT EXISTS group_id TEXT;

      CREATE TABLE IF NOT EXISTS ai_reports (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        report_type TEXT NOT NULL,
        period_start TIMESTAMP NOT NULL,
        period_end TIMESTAMP NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS wallet_operator_id TEXT;

      CREATE TABLE IF NOT EXISTS operator_templates (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        operator_id TEXT NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS agent_configs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        config JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS agent_flow_states (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        current_step TEXT NOT NULL,
        collected_data JSONB NOT NULL DEFAULT '{}',
        metadata JSONB NOT NULL DEFAULT '{}',
        started_at TIMESTAMP NOT NULL DEFAULT NOW(),
        last_interaction_at TIMESTAMP NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMP,
        outcome TEXT
      );

      CREATE TABLE IF NOT EXISTS round_robin_state (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        sector_id TEXT NOT NULL,
        last_assigned_operator_id TEXT,
        assignment_count JSONB NOT NULL DEFAULT '{}',
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS internal_messages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        operator_id TEXT NOT NULL,
        direction TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}',
        read INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS knowledge_folders (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        parent_id TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS knowledge_files (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        folder_id TEXT,
        name TEXT NOT NULL,
        size TEXT NOT NULL,
        type TEXT NOT NULL,
        format TEXT NOT NULL,
        content TEXT,
        uploaded_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ai_usage_logs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        feature TEXT NOT NULL,
        model TEXT NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd TEXT NOT NULL,
        cost_brl TEXT NOT NULL,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'success',
        error_message TEXT,
        metadata JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      ALTER TABLE ai_usage_logs ADD COLUMN IF NOT EXISTS latency_ms INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE ai_usage_logs ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'success';
      ALTER TABLE ai_usage_logs ADD COLUMN IF NOT EXISTS error_message TEXT;
      ALTER TABLE ai_usage_logs ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}';

      CREATE TABLE IF NOT EXISTS ai_reports (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        type TEXT NOT NULL,
        period TEXT NOT NULL,
        report_markdown TEXT NOT NULL,
        report_data JSONB,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS type TEXT;
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS period TEXT;
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS report_markdown TEXT;
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS report_data JSONB;
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS stage TEXT NOT NULL DEFAULT 'rascunho';
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS current_version TEXT NOT NULL DEFAULT 'v1';
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS headline TEXT;
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS summary TEXT;
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS confidence INTEGER DEFAULT 90;

      CREATE TABLE IF NOT EXISTS ai_report_versions (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        version TEXT NOT NULL,
        created_at TEXT NOT NULL,
        author TEXT NOT NULL,
        note TEXT NOT NULL,
        stage TEXT NOT NULL DEFAULT 'rascunho',
        report_data JSONB
      );

      CREATE TABLE IF NOT EXISTS ai_report_feedback (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        version TEXT NOT NULL,
        section_id TEXT NOT NULL,
        vote TEXT,
        comment TEXT DEFAULT '',
        operator_id TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS voice_calls (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        call_sid TEXT NOT NULL UNIQUE,
        contact_id TEXT,
        from_number TEXT NOT NULL,
        to_number TEXT NOT NULL,
        direction TEXT NOT NULL DEFAULT 'inbound',
        status TEXT NOT NULL DEFAULT 'active',
        started_at TIMESTAMP NOT NULL DEFAULT NOW(),
        ended_at TIMESTAMP,
        duration_seconds INTEGER NOT NULL DEFAULT 0,
        sentiment TEXT DEFAULT 'neutral',
        summary TEXT,
        extracted_info JSONB NOT NULL DEFAULT '{}',
        campaign_id TEXT,
        transcript_done BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS voice_call_messages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        call_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS voice_campaigns (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        total_leads INTEGER NOT NULL DEFAULT 0,
        called_leads INTEGER NOT NULL DEFAULT 0,
        qualified_leads INTEGER NOT NULL DEFAULT 0,
        interval_seconds INTEGER NOT NULL DEFAULT 30,
        max_attempts INTEGER NOT NULL DEFAULT 2,
        objective_id TEXT,
        started_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS voice_objectives (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        emoji TEXT DEFAULT '🎯',
        prompt TEXT NOT NULL,
        collect_fields JSONB NOT NULL DEFAULT '[]',
        actions JSONB NOT NULL DEFAULT '[]',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        is_template BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS voice_campaign_leads (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL,
        name TEXT,
        phone TEXT NOT NULL,
        company TEXT,
        product_interest TEXT,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        call_id TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS voice_agenda (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        client_name TEXT NOT NULL,
        client_phone TEXT NOT NULL,
        company TEXT,
        scheduled_at TIMESTAMP NOT NULL,
        type TEXT NOT NULL DEFAULT 'follow_up',
        status TEXT NOT NULL DEFAULT 'pending',
        priority TEXT NOT NULL DEFAULT 'normal',
        notes TEXT,
        campaign_name TEXT,
        assigned_agent TEXT NOT NULL DEFAULT 'Valentina',
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      ALTER TABLE operators ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMP;
      ALTER TABLE operators ADD COLUMN IF NOT EXISTS usage_date TEXT;
      ALTER TABLE operators ADD COLUMN IF NOT EXISTS usage_seconds_today INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE operators ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE crm_deal_activities ADD COLUMN IF NOT EXISTS assigned_to_operator_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE crm_deal_activities ADD COLUMN IF NOT EXISTS edit_history JSONB NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE crm_deal_activities ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE crm_deal_activities ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMP;
      ALTER TABLE crm_deal_activities ADD COLUMN IF NOT EXISTS pinned_by_operator_id TEXT REFERENCES operators(id) ON DELETE SET NULL;
      ALTER TABLE crm_deal_activities ADD COLUMN IF NOT EXISTS completion_note TEXT;
      CREATE TABLE IF NOT EXISTS crm_deal_file_chunks (
        id TEXT PRIMARY KEY,
        file_id TEXT NOT NULL REFERENCES crm_deal_files(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        chunk_base64 TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_deal_file_chunks_file_idx ON crm_deal_file_chunks(file_id, chunk_index);
      CREATE INDEX IF NOT EXISTS idx_crm_deal_file_chunks_tenant_file ON crm_deal_file_chunks(tenant_id, file_id);
      CREATE INDEX IF NOT EXISTS idx_crm_activities_active_tasks_due
        ON crm_deal_activities (tenant_id, due_date ASC, created_at DESC)
        WHERE status != 'cancelled' AND type NOT IN ('note', 'system_event');
      CREATE INDEX IF NOT EXISTS idx_crm_activities_pending_tasks_due
        ON crm_deal_activities (tenant_id, due_date ASC)
        WHERE status = 'pending' AND type NOT IN ('note', 'system_event');
      CREATE INDEX IF NOT EXISTS idx_crm_activities_assigned_ops_gin
        ON crm_deal_activities USING gin (assigned_to_operator_ids);
      CREATE INDEX IF NOT EXISTS idx_crm_deal_contacts_primary_lookup
        ON crm_deal_contacts (tenant_id, deal_id, is_primary DESC, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_conversations_tenant_contact_updated
        ON conversations (tenant_id, contact_id, updated_at DESC);

      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS entry_channel TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS first_source TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS first_campaign TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS utm_source TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS utm_medium TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS utm_campaign TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS utm_content TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS utm_term TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS click_id TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS landing_page TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS sector_origin TEXT;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS is_legacy BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE contacts ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE;

      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS entry_channel TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS utm_source TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS utm_medium TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS utm_campaign TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS utm_content TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS utm_term TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS click_id TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS landing_page TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS original_pipeline_id TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS sector_origin TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS sector_current TEXT;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS won_at TIMESTAMP;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS lost_at TIMESTAMP;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS is_legacy BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE IF EXISTS rd_marketing_flows ADD COLUMN IF NOT EXISTS token_encrypted TEXT;
      CREATE TABLE IF NOT EXISTS mcp_audit_logs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        key_id TEXT NOT NULL DEFAULT 'primary',
        key_label TEXT NOT NULL DEFAULT 'Link Principal',
        tool_name TEXT NOT NULL,
        tool_label TEXT NOT NULL,
        arguments_summary TEXT NOT NULL DEFAULT '',
        arguments_raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        result_summary TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'success',
        latency_ms INTEGER NOT NULL DEFAULT 0,
        event_type TEXT NOT NULL DEFAULT 'query',
        transport TEXT,
        client_name TEXT,
        client_ip TEXT,
        response_bytes INTEGER,
        response_preview TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_tenant_created
        ON mcp_audit_logs (tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_tenant_key_created
        ON mcp_audit_logs (tenant_id, key_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS webhook_subscriptions (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        secret TEXT NOT NULL,
        events JSONB NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_webhook_subscriptions_tenant
        ON webhook_subscriptions (tenant_id);
      CREATE INDEX IF NOT EXISTS idx_webhook_subscriptions_tenant_active
        ON webhook_subscriptions (tenant_id, is_active);
      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        subscription_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        target_url TEXT NOT NULL,
        payload JSONB NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 6,
        last_status_code INTEGER,
        last_error TEXT,
        last_response_body TEXT,
        next_retry_at TIMESTAMP,
        delivered_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_deliveries_sub_event_uniq
        ON webhook_deliveries (tenant_id, subscription_id, event_id);
      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status_retry
        ON webhook_deliveries (status, next_retry_at);
      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_tenant_created
        ON webhook_deliveries (tenant_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS rd_marketing_scheduled_templates (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        flow_id TEXT NOT NULL REFERENCES rd_marketing_flows(id) ON DELETE CASCADE,
        deal_id TEXT NOT NULL,
        contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
        whatsapp_template_id TEXT NOT NULL,
        client_name TEXT,
        company_name TEXT,
        document TEXT,
        delay_minutes INTEGER NOT NULL DEFAULT 5,
        status TEXT NOT NULL DEFAULT 'pending',
        scheduled_for TIMESTAMP NOT NULL,
        triggered_at TIMESTAMP NOT NULL DEFAULT NOW(),
        processed_at TIMESTAMP,
        cancel_reason TEXT,
        lease_token TEXT,
        lease_until TIMESTAMP,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_rd_sched_tpl_due
        ON rd_marketing_scheduled_templates (tenant_id, status, scheduled_for);
      CREATE INDEX IF NOT EXISTS idx_rd_sched_tpl_contact_status
        ON rd_marketing_scheduled_templates (tenant_id, contact_id, status);
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS supervisor_attention_at TIMESTAMP;
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS supervisor_attention_operator_id TEXT;
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS supervisor_attention_message TEXT;
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS supervisor_attention_by TEXT;
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS supervisor_attention_message_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_conversations_tenant_attention
        ON conversations (tenant_id, supervisor_attention_at DESC)
        WHERE supervisor_attention_at IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_rd_sched_tpl_one_pending_per_contact
        ON rd_marketing_scheduled_templates (tenant_id, contact_id)
        WHERE status = 'pending';
      ALTER TABLE lc_messages ADD COLUMN IF NOT EXISTS quoted_message_id TEXT;
      ALTER TABLE lc_messages ADD COLUMN IF NOT EXISTS quoted_message_sender TEXT;
      ALTER TABLE lc_messages ADD COLUMN IF NOT EXISTS quoted_message_content TEXT;
      ALTER TABLE media_files ALTER COLUMN base64_data DROP NOT NULL;
      ALTER TABLE media_files ADD COLUMN IF NOT EXISTS storage_provider TEXT NOT NULL DEFAULT 'postgres_base64';
      ALTER TABLE media_files ADD COLUMN IF NOT EXISTS storage_key TEXT;
      ALTER TABLE media_files ADD COLUMN IF NOT EXISTS sha256 TEXT;
      CREATE INDEX IF NOT EXISTS idx_media_files_tenant_storage_key
        ON media_files (tenant_id, storage_key)
        WHERE storage_key IS NOT NULL;
      ALTER TABLE crm_deal_files ADD COLUMN IF NOT EXISTS storage_provider TEXT NOT NULL DEFAULT 'postgres_chunks';
      ALTER TABLE crm_deal_files ADD COLUMN IF NOT EXISTS storage_key TEXT;
      ALTER TABLE crm_deal_files ADD COLUMN IF NOT EXISTS sha256 TEXT;
      CREATE INDEX IF NOT EXISTS idx_crm_deal_files_tenant_storage_key
        ON crm_deal_files (tenant_id, storage_key)
        WHERE storage_key IS NOT NULL;
      ALTER TABLE knowledge_files ADD COLUMN IF NOT EXISTS storage_provider TEXT NOT NULL DEFAULT 'inline_content';
      ALTER TABLE knowledge_files ADD COLUMN IF NOT EXISTS storage_key TEXT;
      ALTER TABLE knowledge_files ADD COLUMN IF NOT EXISTS sha256 TEXT;
      ALTER TABLE knowledge_files ADD COLUMN IF NOT EXISTS mime_type TEXT;
      ALTER TABLE knowledge_files ADD COLUMN IF NOT EXISTS file_size INTEGER;
      CREATE INDEX IF NOT EXISTS idx_knowledge_files_tenant_storage_key
        ON knowledge_files (tenant_id, storage_key)
        WHERE storage_key IS NOT NULL;
      ALTER TABLE sectors ADD COLUMN IF NOT EXISTS manager_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE sectors ADD COLUMN IF NOT EXISTS report_profile TEXT NOT NULL DEFAULT 'comercial';
      ALTER TABLE operators ADD COLUMN IF NOT EXISTS restrict_gestao_to_managed_sectors BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS scope_key TEXT NOT NULL DEFAULT 'all';
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS scope_label TEXT;
      ALTER TABLE ai_reports ADD COLUMN IF NOT EXISTS scope_sector_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
      CREATE INDEX IF NOT EXISTS idx_ai_reports_tenant_type_period_scope
        ON ai_reports (tenant_id, type, period, scope_key);
      CREATE TABLE IF NOT EXISTS conversation_alert_assessments (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        last_client_message_id TEXT NOT NULL,
        last_client_message_at TIMESTAMP NOT NULL,
        classification TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0,
        reason TEXT NOT NULL DEFAULT '',
        suggested_followup_at TIMESTAMP,
        model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
        manual_override TEXT,
        override_by_operator_id TEXT,
        override_at TIMESTAMP,
        override_note TEXT,
        assessed_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_conv_alert_assess_tenant_conv
        ON conversation_alert_assessments (tenant_id, conversation_id);
      CREATE INDEX IF NOT EXISTS idx_conv_alert_assess_tenant_msg
        ON conversation_alert_assessments (tenant_id, conversation_id, last_client_message_id);
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS sector_id TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS audit_profile TEXT NOT NULL DEFAULT 'comercial';
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS nps_score INTEGER;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS nps_band TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS recurrence_category_key TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS recurrence_category_label TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS recurrence_subtheme TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS machine_model TEXT;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS issue_resolved BOOLEAN;
      ALTER TABLE ai_conversation_audits ADD COLUMN IF NOT EXISTS has_missing_part_signal BOOLEAN NOT NULL DEFAULT FALSE;
      CREATE TABLE IF NOT EXISTS recurrence_categories (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        key TEXT NOT NULL,
        label TEXT NOT NULL,
        description TEXT DEFAULT '',
        applies_to_profiles JSONB NOT NULL DEFAULT '["pos_venda","pecas","geral"]'::jsonb,
        color TEXT DEFAULT '#2563eb',
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_recurrence_categories_tenant_key
        ON recurrence_categories (tenant_id, key);
      CREATE TABLE IF NOT EXISTS ai_missing_parts_signals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        audit_id TEXT,
        operator_id TEXT,
        sector_id TEXT,
        contact_id TEXT,
        contact_name TEXT,
        part_name_raw TEXT NOT NULL,
        part_name_normalized TEXT NOT NULL,
        part_type TEXT NOT NULL DEFAULT 'peca',
        machine_model TEXT,
        evidence_quote TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.8,
        status TEXT NOT NULL DEFAULT 'open',
        status_note TEXT,
        status_updated_by TEXT,
        status_updated_at TIMESTAMP,
        detected_at TIMESTAMP NOT NULL DEFAULT NOW(),
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_missing_parts_tenant_conv_part
        ON ai_missing_parts_signals (tenant_id, conversation_id, part_name_normalized);
      CREATE TABLE IF NOT EXISTS one_on_one_decks (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        period_key TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'team',
        target_operator_id TEXT,
        payload_json JSONB NOT NULL,
        edited_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_by TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_one_on_one_decks_unique
        ON one_on_one_decks (tenant_id, scope_key, period_key, mode, COALESCE(target_operator_id, '__all__'));
      ALTER TABLE operators ADD COLUMN IF NOT EXISTS seen_feature_announcements JSONB NOT NULL DEFAULT '{}'::jsonb;
    `);
    console.log("[db] ✓ Compatibilidade do schema verificada com sucesso.");
  } catch (e: any) {
    console.warn("[db] Aviso na verificação de compatibilidade:", e?.message ?? e);
  } finally {
    await setupClient.end();
  }
}


