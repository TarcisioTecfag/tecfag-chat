-- Suporte híbrido a Object Storage (S3 / Railway Storage Bucket) em media_files,
-- preservando integralmente as mídias já salvas em base64_data no PostgreSQL.
ALTER TABLE media_files
  ALTER COLUMN base64_data DROP NOT NULL;

ALTER TABLE media_files
  ADD COLUMN IF NOT EXISTS storage_provider TEXT NOT NULL DEFAULT 'postgres_base64';

ALTER TABLE media_files
  ADD COLUMN IF NOT EXISTS storage_key TEXT;

ALTER TABLE media_files
  ADD COLUMN IF NOT EXISTS sha256 TEXT;

CREATE INDEX IF NOT EXISTS idx_media_files_tenant_storage_key
  ON media_files (tenant_id, storage_key)
  WHERE storage_key IS NOT NULL;
