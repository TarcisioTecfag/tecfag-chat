-- 0079_sector_report_profile.sql
-- Perfil operacional de relatórios e indicadores por setor:
-- 'comercial' | 'pos_venda' | 'financeiro' | 'geral'

ALTER TABLE sectors
  ADD COLUMN IF NOT EXISTS report_profile TEXT NOT NULL DEFAULT 'comercial';

-- Classificação inicial inteligente (executa uma única vez via app_deploy_migrations)
-- Mantém setores comerciais (incluindo Valem Comercial) em 'comercial'.
UPDATE sectors
SET report_profile = 'pos_venda'
WHERE report_profile = 'comercial'
  AND LOWER(name) ~ '(suporte|p[oó]s[\s-]*venda|assist[eê]ncia|atendimento\s+t[eé]cnico|recep[cç][aã]o|administrativo)';

UPDATE sectors
SET report_profile = 'financeiro'
WHERE report_profile = 'comercial'
  AND LOWER(name) ~ '(financeiro|cobran[cç]a|faturamento|contas\s+a)';
