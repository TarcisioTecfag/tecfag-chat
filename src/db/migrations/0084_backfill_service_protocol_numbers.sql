-- 0084_backfill_service_protocol_numbers.sql
-- Backfill idempotente de números de protocolo oficiais (ex.: ATD-0001) para
-- todos os chamados antigos em funis com modalidade 'service' que ainda estão
-- sem protocol_number.
--
-- Garantias:
-- 1. Isolamento multi-tenant: particiona por (tenant_id, pipeline_id) e atua
--    EXCLUSIVAMENTE em funis com mode = 'service', preservando 100% dos funis
--    comerciais e demais tenants sem funil 'service'.
-- 2. Imutabilidade: nunca sobrescreve protocol_number já preenchido.
-- 3. Sem colisão: continua a partir de GREATEST(protocol_sequence, maior sufixo
--    numérico já emitido no mesmo funil/prefixo) e atualiza protocol_sequence.
-- 4. Preserva updated_at, sla_due_at, status e demais campos operacionais.
-- 5. 100% idempotente em reexecuções.

WITH service_pipelines AS (
  SELECT
    p.id AS pipeline_id,
    p.tenant_id,
    COALESCE(
      NULLIF(
        LEFT(
          REGEXP_REPLACE(
            UPPER(BTRIM(COALESCE(p.service_config->>'protocolPrefix', 'ATD'))),
            '[^A-Z0-9]',
            '',
            'g'
          ),
          8
        ),
        ''
      ),
      'ATD'
    ) AS clean_prefix,
    COALESCE(p.protocol_sequence, 0) AS current_sequence
  FROM crm_pipelines p
  WHERE p.mode = 'service'
),
pipeline_bases AS (
  SELECT
    sp.pipeline_id,
    sp.tenant_id,
    sp.clean_prefix,
    GREATEST(
      sp.current_sequence,
      COALESCE(
        (
          SELECT MAX(SUBSTRING(d2.protocol_number FROM '([0-9]+)$')::integer)
          FROM crm_deals d2
          WHERE d2.tenant_id = sp.tenant_id
            AND d2.pipeline_id = sp.pipeline_id
            AND d2.protocol_number IS NOT NULL
            AND d2.protocol_number ~ ('^' || sp.clean_prefix || '-[0-9]{1,9}$')
        ),
        0
      )
    ) AS base_sequence
  FROM service_pipelines sp
),
numbered_deals AS (
  SELECT
    d.id AS deal_id,
    d.tenant_id,
    d.pipeline_id,
    pb.clean_prefix,
    (
      pb.base_sequence
      + ROW_NUMBER() OVER (
          PARTITION BY d.tenant_id, d.pipeline_id
          ORDER BY d.created_at ASC, d.id ASC
        )
    )::integer AS next_seq
  FROM crm_deals d
  INNER JOIN pipeline_bases pb
    ON pb.tenant_id = d.tenant_id
   AND pb.pipeline_id = d.pipeline_id
  WHERE d.protocol_number IS NULL
     OR BTRIM(d.protocol_number) = ''
),
updated_deals AS (
  UPDATE crm_deals d
  SET protocol_number =
    nd.clean_prefix || '-' || LPAD(nd.next_seq::text, GREATEST(4, LENGTH(nd.next_seq::text)), '0')
  FROM numbered_deals nd
  WHERE d.id = nd.deal_id
    AND d.tenant_id = nd.tenant_id
  RETURNING d.tenant_id, d.pipeline_id, nd.next_seq
),
max_assigned AS (
  SELECT
    tenant_id,
    pipeline_id,
    MAX(next_seq) AS max_seq
  FROM updated_deals
  GROUP BY tenant_id, pipeline_id
)
UPDATE crm_pipelines p
SET protocol_sequence = GREATEST(COALESCE(p.protocol_sequence, 0), ma.max_seq)
FROM max_assigned ma
WHERE p.id = ma.pipeline_id
  AND p.tenant_id = ma.tenant_id;
