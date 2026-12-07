-- 0078_sector_managers_and_gestao_scope.sql
-- Gestão por Setores & Visão de Gestores (Monitoramento, Estatísticas e Relatórios IA)

ALTER TABLE sectors
  ADD COLUMN IF NOT EXISTS manager_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE operators
  ADD COLUMN IF NOT EXISTS restrict_gestao_to_managed_sectors BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE ai_reports
  ADD COLUMN IF NOT EXISTS scope_key TEXT NOT NULL DEFAULT 'all';

ALTER TABLE ai_reports
  ADD COLUMN IF NOT EXISTS scope_label TEXT;

ALTER TABLE ai_reports
  ADD COLUMN IF NOT EXISTS scope_sector_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_ai_reports_tenant_type_period_scope
  ON ai_reports (tenant_id, type, period, scope_key);
