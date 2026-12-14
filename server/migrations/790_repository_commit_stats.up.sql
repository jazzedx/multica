-- A code host recomputes a commit's diff for every stats request, and one
-- snapshot commit can take seconds to diff. Commit line counts never change, so
-- keep the ones already computed: a board window then pays for a commit once
-- instead of on every load.
CREATE TABLE IF NOT EXISTS repository_commit_stats (
    repository_id TEXT NOT NULL,
    sha TEXT NOT NULL,
    additions BIGINT NOT NULL CHECK (additions >= 0),
    deletions BIGINT NOT NULL CHECK (deletions >= 0),
    computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (repository_id, sha)
);

CREATE INDEX IF NOT EXISTS idx_repository_commit_stats_computed_at
    ON repository_commit_stats (computed_at);
