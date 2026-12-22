-- One build deployment record per CI build. Versions are vx.y.z where x is
-- year - 2026, y the month (1-12) and z the sequence within that month. Every
-- build consumes a number, including failed ones. The unique index lives in
-- 90890 so it can be built CONCURRENTLY.
CREATE TABLE IF NOT EXISTS build_deployments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    repository_id uuid,
    version text NOT NULL,
    year_offset int NOT NULL,
    month int NOT NULL,
    seq int NOT NULL,
    commit_sha text NOT NULL DEFAULT '',
    commit_subject text NOT NULL DEFAULT '',
    branch text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'building',
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    deployed_at timestamptz,
    image text NOT NULL DEFAULT '',
    environment text NOT NULL DEFAULT '',
    triggered_by text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT build_deployments_status_check CHECK (status IN ('building', 'succeeded', 'failed')),
    CONSTRAINT build_deployments_month_check CHECK (month BETWEEN 1 AND 12),
    CONSTRAINT build_deployments_seq_check CHECK (seq >= 1),
    CONSTRAINT build_deployments_year_offset_check CHECK (year_offset >= 0)
);
