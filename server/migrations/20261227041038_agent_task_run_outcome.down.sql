-- Reverts 20261227041038_agent_task_run_outcome.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

ALTER TABLE agent_task_queue DROP COLUMN IF EXISTS outcome;
