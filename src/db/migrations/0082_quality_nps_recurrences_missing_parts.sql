-- 0082_quality_nps_recurrences_missing_parts.sql
-- Evolução do Módulo de Gestão (Pós-Venda, Suporte Técnico, Administrativo & Peças):
-- 1. Colunas de NPS Implícito IA, Recorrência (Categoria + Subtema + Máquina) e Peças Faltantes em ai_conversation_audits
-- 2. Tabela recurrence_categories (taxonomia configurável por tenant)
-- 3. Tabela ai_missing_parts_signals (demanda de peças/insumos sem pronta entrega)
-- 4. Tabela one_on_one_decks (rascunhos/cache editáveis do PDF 16:9 One-on-One)
-- 5. Auto-classificação idempotente de setores de Peças em sectors.report_profile = 'pecas'

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS sector_id TEXT REFERENCES sectors(id) ON DELETE SET NULL;

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS audit_profile TEXT NOT NULL DEFAULT 'comercial';

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS nps_score INTEGER;

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS nps_band TEXT;

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS recurrence_category_key TEXT;

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS recurrence_category_label TEXT;

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS recurrence_subtheme TEXT;

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS machine_model TEXT;

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS issue_resolved BOOLEAN;

ALTER TABLE ai_conversation_audits
  ADD COLUMN IF NOT EXISTS has_missing_part_signal BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_ai_audits_tenant_audited_at
  ON ai_conversation_audits (tenant_id, audited_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_audits_tenant_recurrence
  ON ai_conversation_audits (tenant_id, recurrence_category_key, audited_at DESC)
  WHERE recurrence_category_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ai_audits_tenant_machine
  ON ai_conversation_audits (tenant_id, machine_model, audited_at DESC)
  WHERE machine_model IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ai_audits_tenant_nps
  ON ai_conversation_audits (tenant_id, nps_band, audited_at DESC)
  WHERE nps_band IS NOT NULL;

CREATE TABLE IF NOT EXISTS recurrence_categories (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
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
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  audit_id TEXT REFERENCES ai_conversation_audits(id) ON DELETE SET NULL,
  operator_id TEXT REFERENCES operators(id) ON DELETE SET NULL,
  sector_id TEXT REFERENCES sectors(id) ON DELETE SET NULL,
  contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  contact_name TEXT,
  part_name_raw TEXT NOT NULL,
  part_name_normalized TEXT NOT NULL,
  part_type TEXT NOT NULL DEFAULT 'peca',
  machine_model TEXT,
  evidence_quote TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.8,
  status TEXT NOT NULL DEFAULT 'open',
  status_note TEXT,
  status_updated_by TEXT REFERENCES operators(id) ON DELETE SET NULL,
  status_updated_at TIMESTAMP,
  detected_at TIMESTAMP NOT NULL DEFAULT NOW(),
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_missing_parts_tenant_conv_part
  ON ai_missing_parts_signals (tenant_id, conversation_id, part_name_normalized);

CREATE INDEX IF NOT EXISTS idx_missing_parts_tenant_detected
  ON ai_missing_parts_signals (tenant_id, detected_at DESC);

CREATE INDEX IF NOT EXISTS idx_missing_parts_tenant_status
  ON ai_missing_parts_signals (tenant_id, status, detected_at DESC);

CREATE TABLE IF NOT EXISTS one_on_one_decks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  scope_key TEXT NOT NULL,
  period_key TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'team',
  target_operator_id TEXT,
  payload_json JSONB NOT NULL,
  edited_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT REFERENCES operators(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_on_one_decks_unique
  ON one_on_one_decks (tenant_id, scope_key, period_key, mode, COALESCE(target_operator_id, '__all__'));

-- Auto-classificação idempotente de setores de Peças (sem tocar em setores já customizados ou comerciais de máquinas)
UPDATE sectors
SET report_profile = 'pecas'
WHERE report_profile = 'comercial'
  AND LOWER(name) ~ '(pe[cç]as|reposi[cç][aã]o|insumos?)';
