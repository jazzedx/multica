-- The deploy bus: a build waits out a merge window and carries every commit
-- that lands meanwhile, a later bus supersedes a queued one whose commit it
-- already brought live, and an express commit message skips the window.
ALTER TABLE build_deployments
    ADD COLUMN IF NOT EXISTS superseded_by uuid,
    ADD COLUMN IF NOT EXISTS is_express boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS express_downgraded boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS queued_at timestamptz,
    ADD COLUMN IF NOT EXISTS batch_head_sha text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS batch_commit_count int NOT NULL DEFAULT 0;

-- queued and superseded join the build lifecycle. Rebuild the constraint so a
-- database that already has it (conditionally skipped migrations are recorded
-- in schema_migrations) takes the new one idempotently.
ALTER TABLE build_deployments
    DROP CONSTRAINT IF EXISTS build_deployments_status_check;
ALTER TABLE build_deployments
    ADD CONSTRAINT build_deployments_status_check
    CHECK (status IN ('building', 'succeeded', 'failed', 'queued', 'superseded'));
