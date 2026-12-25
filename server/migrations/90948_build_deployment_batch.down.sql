ALTER TABLE build_deployments
    DROP CONSTRAINT IF EXISTS build_deployments_status_check;
-- Rows still queued or superseded have no pre-bus equivalent; a build that
-- never ran to completion is recorded as failed.
UPDATE build_deployments SET status = 'failed' WHERE status IN ('queued', 'superseded');
ALTER TABLE build_deployments
    ADD CONSTRAINT build_deployments_status_check
    CHECK (status IN ('building', 'succeeded', 'failed'));
ALTER TABLE build_deployments
    DROP COLUMN IF EXISTS superseded_by,
    DROP COLUMN IF EXISTS is_express,
    DROP COLUMN IF EXISTS express_downgraded,
    DROP COLUMN IF EXISTS queued_at,
    DROP COLUMN IF EXISTS batch_head_sha,
    DROP COLUMN IF EXISTS batch_commit_count;
