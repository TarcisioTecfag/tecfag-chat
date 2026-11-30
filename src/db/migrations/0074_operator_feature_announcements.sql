-- Persistência por operador dos avisos/wizards de novidades já confirmados ("Ok, entendi")
ALTER TABLE operators
  ADD COLUMN IF NOT EXISTS seen_feature_announcements jsonb NOT NULL DEFAULT '{}'::jsonb;
