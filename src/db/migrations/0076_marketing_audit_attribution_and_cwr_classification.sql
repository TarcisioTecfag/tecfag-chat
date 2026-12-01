-- 0076: Auditoria MKT — Atribuição RD Marketing × WhatsApp (De-Para / Dedup) & Classificação CWR (SEMI - PERSONNALITÉ / MÁQUINA DE INTERESSE)
-- Todas as tabelas são estritamente isoladas por tenant_id (multi-tenant) e opt-in (marketing_audit_settings.enabled = FALSE por padrão).

-- 1. Configurações centrais da Auditoria MKT por tenant
CREATE TABLE IF NOT EXISTS marketing_audit_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  attribution_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  attribution_auto_merge BOOLEAN NOT NULL DEFAULT TRUE,
  window_before_seconds INTEGER NOT NULL DEFAULT 30,
  window_after_seconds INTEGER NOT NULL DEFAULT 180,
  delayed_rd_lookback_minutes INTEGER NOT NULL DEFAULT 60,
  cwr_classification_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  cwr_confidence_threshold REAL NOT NULL DEFAULT 0.85,
  trigger_on_value_change BOOLEAN NOT NULL DEFAULT TRUE,
  trigger_on_products_change BOOLEAN NOT NULL DEFAULT TRUE,
  trigger_on_owner_change BOOLEAN NOT NULL DEFAULT TRUE,
  trigger_on_deal_won BOOLEAN NOT NULL DEFAULT TRUE,
  reeval_debounce_seconds INTEGER NOT NULL DEFAULT 20,
  bulk_ignore_threshold INTEGER NOT NULL DEFAULT 10,
  cwr_pipeline_id TEXT,
  semi_personnalite_field_id TEXT,
  machine_interest_field_id TEXT,
  updated_by TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- 2. Regras De-Para de primeira frase WhatsApp -> Campanha / Fluxos RD Marketing / Fonte Fixa
CREATE TABLE IF NOT EXISTS marketing_phrase_depara_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  phrase TEXT NOT NULL,
  normalized_phrase TEXT NOT NULL,
  rule_type TEXT NOT NULL DEFAULT 'rd_conversion',
  primary_campaign TEXT NOT NULL,
  secondary_campaign TEXT,
  rd_flow_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  fixed_source TEXT,
  ambiguous_requires_review BOOLEAN NOT NULL DEFAULT FALSE,
  priority INTEGER NOT NULL DEFAULT 100,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_phrase_depara_tenant_enabled_priority
  ON marketing_phrase_depara_rules (tenant_id, enabled, priority);

-- 3. Índice estruturado de conversões RD Marketing recebidas (janela temporal + DDD + nome)
CREATE TABLE IF NOT EXISTS rd_marketing_conversion_captures (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT,
  flow_id TEXT NOT NULL,
  flow_name TEXT,
  contact_id TEXT,
  deal_id TEXT,
  phone TEXT,
  phone_identity TEXT,
  ddd TEXT,
  lead_name TEXT,
  normalized_name TEXT,
  email TEXT,
  conversion_occurred_at TIMESTAMP NOT NULL,
  conversion_timestamp_source TEXT NOT NULL DEFAULT 'payload',
  webhook_received_at TIMESTAMP NOT NULL DEFAULT NOW(),
  source TEXT,
  campaign TEXT,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_content TEXT,
  utm_term TEXT,
  click_id TEXT,
  landing_page TEXT,
  match_status TEXT NOT NULL DEFAULT 'unmatched',
  matched_conversation_id TEXT,
  matched_audit_id TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rd_conv_captures_tenant_flow_ddd_occurred
  ON rd_marketing_conversion_captures (tenant_id, flow_id, ddd, conversion_occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_rd_conv_captures_tenant_deal
  ON rd_marketing_conversion_captures (tenant_id, deal_id);

CREATE INDEX IF NOT EXISTS idx_rd_conv_captures_tenant_event
  ON rd_marketing_conversion_captures (tenant_id, event_id);

-- 4. Capturas de primeira frase inbound do WhatsApp (suporte a match bidirecional WA <-> RD atrasado)
CREATE TABLE IF NOT EXISTS wa_inbound_phrase_captures (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  message_id TEXT,
  phone TEXT,
  ddd TEXT,
  push_name TEXT,
  normalized_push_name TEXT,
  raw_text TEXT NOT NULL,
  matched_rule_id TEXT,
  candidate_flow_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  message_occurred_at TIMESTAMP NOT NULL,
  match_status TEXT NOT NULL DEFAULT 'unmatched',
  matched_capture_id TEXT,
  matched_audit_id TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wa_phrase_captures_tenant_ddd_occurred
  ON wa_inbound_phrase_captures (tenant_id, ddd, message_occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_wa_phrase_captures_tenant_conv
  ON wa_inbound_phrase_captures (tenant_id, conversation_id);

-- 5. Trilha de auditoria e fila de revisão de atribuição / unificação RD × WhatsApp
CREATE TABLE IF NOT EXISTS marketing_attribution_audits (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  direction TEXT NOT NULL,
  confidence_score REAL,
  match_signals JSONB NOT NULL DEFAULT '{}'::jsonb,
  candidate_captures JSONB NOT NULL DEFAULT '[]'::jsonb,
  rule_id TEXT,
  wa_capture_id TEXT,
  rd_capture_id TEXT,
  conversation_id TEXT,
  winner_contact_id TEXT,
  loser_contact_id TEXT,
  winner_deal_id TEXT,
  loser_deal_id TEXT,
  before_snapshot JSONB,
  after_snapshot JSONB,
  applied_attribution JSONB,
  reviewed_by TEXT,
  reviewed_at TIMESTAMP,
  review_note TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_attr_audits_tenant_status_created
  ON marketing_attribution_audits (tenant_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mkt_attr_audits_tenant_winner_deal
  ON marketing_attribution_audits (tenant_id, winner_deal_id);

-- 6. Estado operacional de classificação CWR por negociação (trava manual + debounce de gatilhos)
CREATE TABLE IF NOT EXISTS marketing_deal_classification_state (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id TEXT NOT NULL,
  manual_locked BOOLEAN NOT NULL DEFAULT FALSE,
  locked_by TEXT,
  locked_at TIMESTAMP,
  lock_reason TEXT,
  last_classified_at TIMESTAMP,
  last_trigger TEXT,
  last_confidence REAL,
  last_catalog_machine_id TEXT,
  pending_triggers JSONB NOT NULL DEFAULT '[]'::jsonb,
  next_reeval_at TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, deal_id)
);

CREATE INDEX IF NOT EXISTS idx_mkt_deal_class_state_tenant_reeval
  ON marketing_deal_classification_state (tenant_id, next_reeval_at)
  WHERE next_reeval_at IS NOT NULL;

-- 7. Trilha de auditoria das classificações SEMI - PERSONNALITÉ / MÁQUINA DE INTERESSE
CREATE TABLE IF NOT EXISTS marketing_cwr_classification_audits (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id TEXT NOT NULL,
  conversation_id TEXT,
  trigger_type TEXT NOT NULL,
  status TEXT NOT NULL,
  previous_line TEXT,
  new_line TEXT,
  previous_machine TEXT,
  new_machine TEXT,
  catalog_machine_id TEXT,
  confidence REAL,
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  rationale TEXT,
  ai_model TEXT,
  ai_tokens_in INTEGER,
  ai_tokens_out INTEGER,
  reviewed_by TEXT,
  reviewed_at TIMESTAMP,
  review_note TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_cwr_audits_tenant_status_created
  ON marketing_cwr_classification_audits (tenant_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mkt_cwr_audits_tenant_deal_created
  ON marketing_cwr_classification_audits (tenant_id, deal_id, created_at DESC);

-- 8. Jobs duráveis e retomáveis de backfill (CWR histórico & atribuição retroativa)
CREATE TABLE IF NOT EXISTS marketing_backfill_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'dry_run',
  status TEXT NOT NULL DEFAULT 'pending',
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_candidates INTEGER NOT NULL DEFAULT 0,
  processed_count INTEGER NOT NULL DEFAULT 0,
  deterministic_count INTEGER NOT NULL DEFAULT 0,
  ai_count INTEGER NOT NULL DEFAULT 0,
  auto_applied_count INTEGER NOT NULL DEFAULT 0,
  review_queued_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  actual_cost_usd REAL NOT NULL DEFAULT 0,
  cursor_deal_id TEXT,
  last_error TEXT,
  created_by TEXT,
  started_at TIMESTAMP,
  completed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_backfill_jobs_tenant_status_created
  ON marketing_backfill_jobs (tenant_id, status, created_at DESC);

-- 9. Itens individuais de cada job de backfill (dry-run preview + aprovação seletiva + aplicação)
CREATE TABLE IF NOT EXISTS marketing_backfill_job_items (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES marketing_backfill_jobs(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id TEXT NOT NULL,
  conversation_id TEXT,
  deal_title TEXT,
  status TEXT NOT NULL,
  method TEXT,
  confidence REAL,
  before_data JSONB,
  proposed_data JSONB,
  rationale TEXT,
  requires_approval BOOLEAN NOT NULL DEFAULT FALSE,
  approved BOOLEAN,
  error_message TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_backfill_items_job_status
  ON marketing_backfill_job_items (job_id, status);

CREATE INDEX IF NOT EXISTS idx_mkt_backfill_items_tenant_deal
  ON marketing_backfill_job_items (tenant_id, deal_id);
