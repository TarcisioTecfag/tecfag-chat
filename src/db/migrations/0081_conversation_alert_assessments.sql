-- 0081_conversation_alert_assessments.sql
-- Classificação contextual de expectativa de resposta do cliente na Central de Alertas.
-- Evita falsos alertas de SLA para encerramentos/cortesias ("obrigado", "descobri hehe"),
-- adiamentos pelo cliente ("segunda conversamos", "retorno depois") e URAs automáticas,
-- com invalidação imediata quando last_client_message_id mudar e suporte a override manual.

CREATE TABLE IF NOT EXISTS conversation_alert_assessments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  last_client_message_id TEXT NOT NULL,
  last_client_message_at TIMESTAMP NOT NULL,
  classification TEXT NOT NULL, -- 'needs_reply' | 'closing_courtesy' | 'deferred_by_client' | 'auto_reply_or_noise'
  confidence REAL NOT NULL DEFAULT 0, -- 0.0 .. 1.0
  reason TEXT NOT NULL DEFAULT '',
  suggested_followup_at TIMESTAMP,
  model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
  manual_override TEXT, -- NULL | 'force_alert' | 'force_dismiss'
  override_by_operator_id TEXT REFERENCES operators(id) ON DELETE SET NULL,
  override_at TIMESTAMP,
  override_note TEXT,
  assessed_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_conv_alert_assess_tenant_conv
  ON conversation_alert_assessments (tenant_id, conversation_id);

CREATE INDEX IF NOT EXISTS idx_conv_alert_assess_tenant_msg
  ON conversation_alert_assessments (tenant_id, conversation_id, last_client_message_id);
