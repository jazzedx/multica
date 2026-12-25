-- Reverts 20261225165106_repository_code_author_binding.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).
DROP TABLE IF EXISTS repository_code_author_binding;
