-- 0080_sector_pipelines.sql
-- Vínculo híbrido Setor ↔ Funil(is) do CRM (pipeline_ids jsonb).
-- Permite que Relatórios IA e CRM Analytics cruzem os cards do(s) funil(is)
-- do setor com os operadores responsáveis daquele setor, evitando vazamento
-- de cards comerciais/legados de outros funis (mesmo quando dois setores
-- compartilham o mesmo funil, como Suporte Técnico e Pós-Venda).

ALTER TABLE sectors
  ADD COLUMN IF NOT EXISTS pipeline_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Auto-vínculo inicial idempotente por tenant baseado em correspondência de nome
-- (executa apenas para setores com pipeline_ids ainda vazio; nunca vincula funis de teste).
UPDATE sectors s
SET pipeline_ids = matched.ids
FROM (
  SELECT
    s2.id AS sector_id,
    s2.tenant_id,
    jsonb_agg(p.id ORDER BY p.order_index, p.name) AS ids
  FROM sectors s2
  JOIN crm_pipelines p
    ON p.tenant_id = s2.tenant_id
   AND LOWER(p.name) !~ '(funil[[:space:]]+de[[:space:]]+test|testes?($|[^a-z0-9]))'
  WHERE jsonb_array_length(COALESCE(s2.pipeline_ids, '[]'::jsonb)) = 0
    AND (
      (LOWER(s2.name) ~ 'm[aá]quinas' AND LOWER(p.name) ~ 'm[aá]quinas')
      OR (LOWER(s2.name) ~ 'personnalit' AND LOWER(p.name) ~ 'personnalit')
      OR (LOWER(s2.name) ~ 'pe[cç]as' AND LOWER(p.name) ~ 'pe[cç]as')
      OR (LOWER(s2.name) ~ 'projetos?' AND LOWER(p.name) ~ 'projetos?')
      OR (LOWER(s2.name) ~ '(^|[^a-z0-9])sdr([^a-z0-9]|$)' AND LOWER(p.name) ~ '(^|[^a-z0-9])sdr([^a-z0-9]|$)')
      OR (LOWER(s2.name) ~ '(suporte|assist[eê]ncia)' AND LOWER(p.name) ~ '(suporte|assist[eê]ncia)')
      OR (
        LOWER(s2.name) ~ 'p[oó]s[[:space:]-]*venda'
        AND (
          LOWER(p.name) ~ 'p[oó]s[[:space:]-]*venda'
          OR (
            LOWER(p.name) ~ '(suporte|assist[eê]ncia)'
            AND NOT EXISTS (
              SELECT 1 FROM crm_pipelines p2
              WHERE p2.tenant_id = s2.tenant_id
                AND LOWER(p2.name) ~ 'p[oó]s[[:space:]-]*venda'
                AND LOWER(p2.name) !~ '(funil[[:space:]]+de[[:space:]]+test|testes?($|[^a-z0-9]))'
            )
          )
        )
      )
      OR (LOWER(s2.name) ~ '(financeiro|cobran[cç]a|faturamento)' AND LOWER(p.name) ~ '(financeiro|cobran[cç]a|faturamento)')
      OR (LOWER(s2.name) ~ 'comercial' AND LOWER(p.name) ~ '(comercial|vendas)')
    )
  GROUP BY s2.id, s2.tenant_id
) matched
WHERE s.id = matched.sector_id
  AND s.tenant_id = matched.tenant_id
  AND jsonb_array_length(COALESCE(s.pipeline_ids, '[]'::jsonb)) = 0;
