-- Reverts 20261228080023_chat_session_origin.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

DELETE FROM chat_session WHERE origin = 'workbench';
ALTER TABLE chat_session DROP CONSTRAINT IF EXISTS chat_session_origin_check;
ALTER TABLE chat_session DROP COLUMN IF EXISTS origin;
