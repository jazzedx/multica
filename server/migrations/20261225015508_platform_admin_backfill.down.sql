-- Reverts 20261225015508_platform_admin_backfill.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- Only the rows this migration wrote are removed: appointed_by equal to the
-- migration source marker, never a row a root appointed.
DELETE FROM global_admin
WHERE appointed_by = '00000000-0000-0000-0000-000000000380'::uuid;
