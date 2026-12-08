-- 0083_service_pipeline_mode.sql
-- Modalidade nativa de Funil Pós-Venda / Suporte Técnico ('commercial' | 'service').
-- Adiciona configuração de atendimento/SLA/protocolo/CSAT em crm_pipelines,
-- SLA por etapa (horas ou dias) em crm_stage_settings, e campos de chamado
-- (protocolo/OS, prioridade, pausa de SLA, desfecho, retenção, origem comercial,
-- reabertura/reincidência e CSAT) em crm_deals.
-- 100% idempotente e multi-tenant isolado (preserva integralmente funis comerciais).

ALTER TABLE crm_pipelines
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'commercial',
  ADD COLUMN IF NOT EXISTS service_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS protocol_sequence INTEGER NOT NULL DEFAULT 0;

ALTER TABLE crm_stage_settings
  ADD COLUMN IF NOT EXISTS sla_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sla_duration INTEGER,
  ADD COLUMN IF NOT EXISTS sla_unit TEXT NOT NULL DEFAULT 'hours';

ALTER TABLE crm_deals
  ADD COLUMN IF NOT EXISTS protocol_number TEXT,
  ADD COLUMN IF NOT EXISTS service_priority TEXT,
  ADD COLUMN IF NOT EXISTS sla_due_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS sla_paused_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS sla_paused_total_seconds INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS resolution_outcome TEXT,
  ADD COLUMN IF NOT EXISTS is_retention_saved BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS origin_deal_id TEXT,
  ADD COLUMN IF NOT EXISTS reopen_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_reopened_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS csat_score INTEGER,
  ADD COLUMN IF NOT EXISTS csat_comment TEXT,
  ADD COLUMN IF NOT EXISTS csat_sent_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS csat_responded_at TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_crm_deals_tenant_protocol
  ON crm_deals (tenant_id, protocol_number)
  WHERE protocol_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_crm_deals_tenant_origin_deal
  ON crm_deals (tenant_id, origin_deal_id)
  WHERE origin_deal_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_crm_deals_tenant_pipe_sla_due
  ON crm_deals (tenant_id, pipeline_id, sla_due_at)
  WHERE sla_due_at IS NOT NULL;

-- 1. Ativa automaticamente a modalidade 'service' em funis de Suporte Técnico / Pós-Venda / Assistência
-- (ignorando funis de teste e preservando 100% dos funis comerciais).
UPDATE crm_pipelines
SET
  mode = 'service',
  service_config = CASE
    WHEN service_config IS NULL OR service_config = '{}'::jsonb THEN
      jsonb_build_object(
        'protocolPrefix', 'ATD',
        'defaultSlaHours', 48,
        'pauseSlaOnWaiting', true,
        'requireResolutionOutcome', true,
        'csatEnabled', false,
        'csatCooldownHours', 72
      )
    ELSE service_config
  END,
  updated_at = NOW()
WHERE mode = 'commercial'
  AND LOWER(name) ~ '(suporte|p[oó]s[[:space:]-]*venda|assist[eê]ncia[[:space:]]+t[eé]cnica|atendimento[[:space:]]+t[eé]cnico|sac([^a-z0-9]|$)|ouvidoria)'
  AND LOWER(name) !~ '(funil[[:space:]]+de[[:space:]]+test|testes?($|[^a-z0-9]))';

-- 2. Marca etapas terminais (FINALIZADOS / CONCLUÍDOS / RESOLVIDOS / ENCERRADOS)
-- dentro de funis 'service' como etapa de finalização (is_win_stage = true).
UPDATE crm_stages st
SET
  is_win_stage = true,
  updated_at = NOW()
FROM crm_pipelines p
WHERE st.pipeline_id = p.id
  AND st.tenant_id = p.tenant_id
  AND p.mode = 'service'
  AND st.is_win_stage = false
  AND st.is_loss_stage = false
  AND LOWER(TRIM(st.name)) ~ '^(finalizados?|conclu[ií]dos?|resolvidos?|encerrados?)$';

-- 3. Regulariza em lote cards históricos ainda marcados como 'open' dentro das etapas
-- de finalização de funis 'service', preservando updated_at como closed_at para limpar
-- o backlog ativo real sem afetar nenhum funil comercial.
UPDATE crm_deals d
SET
  status = 'won',
  won_at = COALESCE(d.won_at, d.closed_at, d.updated_at, d.created_at),
  closed_at = COALESCE(d.closed_at, d.updated_at, d.created_at),
  resolution_outcome = COALESCE(d.resolution_outcome, 'Finalizado (histórico)')
FROM crm_pipelines p, crm_stages st
WHERE d.pipeline_id = p.id
  AND d.tenant_id = p.tenant_id
  AND d.stage_id = st.id
  AND st.tenant_id = d.tenant_id
  AND p.mode = 'service'
  AND st.is_win_stage = true
  AND d.status = 'open';
