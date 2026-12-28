-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink login-free binding (VTX-410 lightapp path) records its binding with
-- source='lightapp'; widen the check constraint so UpsertBinding does not fail
-- on the new value. Idempotent: drop-if-exists then re-add.
ALTER TABLE welink_user_binding DROP CONSTRAINT IF EXISTS welink_user_binding_source_check;
ALTER TABLE welink_user_binding ADD CONSTRAINT welink_user_binding_source_check CHECK (source = ANY (ARRAY['oauth'::text, 'employee_no'::text, 'lightapp'::text]));