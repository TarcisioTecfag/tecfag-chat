-- Suporte híbrido a Object Storage (S3 / Railway Storage Bucket) em crm_deal_files e knowledge_files,
-- 100% aditivo (zero lock de reescrita e zero exclusão de dados existentes).

ALTER TABLE crm_deal_files
  ADD COLUMN IF NOT EXISTS storage_provider TEXT NOT NULL DEFAULT 'postgres_chunks';

ALTER TABLE crm_deal_files
  ADD COLUMN IF NOT EXISTS storage_key TEXT;

ALTER TABLE crm_deal_files
  ADD COLUMN IF NOT EXISTS sha256 TEXT;

CREATE INDEX IF NOT EXISTS idx_crm_deal_files_tenant_storage_key
  ON crm_deal_files (tenant_id, storage_key)
  WHERE storage_key IS NOT NULL;

ALTER TABLE knowledge_files
  ADD COLUMN IF NOT EXISTS storage_provider TEXT NOT NULL DEFAULT 'inline_content';

ALTER TABLE knowledge_files
  ADD COLUMN IF NOT EXISTS storage_key TEXT;

ALTER TABLE knowledge_files
  ADD COLUMN IF NOT EXISTS sha256 TEXT;

ALTER TABLE knowledge_files
  ADD COLUMN IF NOT EXISTS mime_type TEXT;

ALTER TABLE knowledge_files
  ADD COLUMN IF NOT EXISTS file_size INTEGER;

CREATE INDEX IF NOT EXISTS idx_knowledge_files_tenant_storage_key
  ON knowledge_files (tenant_id, storage_key)
  WHERE storage_key IS NOT NULL;
