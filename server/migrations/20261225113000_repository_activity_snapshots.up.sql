-- Server-side repository activity cache (VTX-385).
-- One row per workspace, repository, credential scope and read window. The
-- history JSON holds the attributed window the API returns, so reopening a
-- board reads this row instead of sweeping the code host again. A background
-- observer checks the newest commit in the window every ten minutes and only
-- refreshes the row when that commit changed.
CREATE TABLE IF NOT EXISTS repository_activity_snapshots (
    workspace_id uuid NOT NULL,
    repository_id text NOT NULL,
    cache_scope text NOT NULL,
    window_kind text NOT NULL,
    since_at timestamptz NOT NULL,
    until_at timestamptz NOT NULL,
    history jsonb NOT NULL,
    head_sha text NOT NULL DEFAULT '',
    refreshed_at timestamptz NOT NULL DEFAULT now(),
    observed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, repository_id, cache_scope, window_kind, since_at, until_at)
);

CREATE INDEX IF NOT EXISTS repository_activity_snapshots_observed_idx
    ON repository_activity_snapshots (observed_at);
CREATE INDEX IF NOT EXISTS repository_activity_snapshots_workspace_idx
    ON repository_activity_snapshots (workspace_id, refreshed_at);
