-- Reverts 20261228082336_welink_binding_source_lightapp.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

ALTER TABLE welink_user_binding DROP CONSTRAINT IF EXISTS welink_user_binding_source_check;
ALTER TABLE welink_user_binding ADD CONSTRAINT welink_user_binding_source_check CHECK (source = ANY (ARRAY['oauth'::text, 'employee_no'::text]));