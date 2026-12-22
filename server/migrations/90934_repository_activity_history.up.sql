-- Raw host history is reused only after a fresh authorized read. Keep one
-- bounded window per member and repository, never a token or a patch.
CREATE TABLE IF NOT EXISTS repository_activity_history (
    workspace_id uuid NOT NULL,
    repository_id text NOT NULL,
    user_id uuid NOT NULL,
    history jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, repository_id, user_id)
);

-- A trusted upstream revision list also covers windows before the import.
CREATE TABLE IF NOT EXISTS repository_upstream (
    workspace_id uuid NOT NULL,
    repository_id text NOT NULL,
    commit_shas text[] NOT NULL,
    PRIMARY KEY (workspace_id, repository_id)
);
