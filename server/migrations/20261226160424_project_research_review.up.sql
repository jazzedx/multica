-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- Research workbench review domain state per project (MULT-267): one JSONB
-- document (candidates / merge proposals / review records / decided
-- fingerprints / counters) plus an optimistic-lock revision. No foreign keys
-- or cascades: project delete and workspace teardown remove the row in
-- application code inside the same transaction (workspaceDeletionManifest).
CREATE TABLE IF NOT EXISTS project_research_review (
    workspace_id    UUID NOT NULL,
    project_id      UUID NOT NULL,
    revision        BIGINT NOT NULL DEFAULT 1,
    state           JSONB NOT NULL,
    updated_by_type TEXT NOT NULL DEFAULT 'member',
    updated_by_id   UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, project_id),
    CONSTRAINT project_research_review_state_object CHECK (jsonb_typeof(state) = 'object')
);
