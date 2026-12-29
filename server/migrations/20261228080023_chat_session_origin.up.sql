-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

ALTER TABLE chat_session
  ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'chat';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_session_origin_check'
  ) THEN
    ALTER TABLE chat_session
      ADD CONSTRAINT chat_session_origin_check CHECK (origin IN ('chat', 'workbench'));
  END IF;
END $$;
