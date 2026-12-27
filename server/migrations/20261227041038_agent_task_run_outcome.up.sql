-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- VTX-461: structured end-of-run description for a task row: the raw stop
-- reason the model runtime reported, its unified classification, and the
-- session-resume outcome. Nullable, and NULL is the normal state for rows
-- written before this migration or by daemons that predate it — a reader must
-- treat NULL as "not reported", never as a completed run.
ALTER TABLE agent_task_queue ADD COLUMN IF NOT EXISTS outcome JSONB;
