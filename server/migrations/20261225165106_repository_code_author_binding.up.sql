-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- Admin overrides that bind a git author identity to a Multica workspace
-- member (VTX-438). The code activity contributor detail lists Git authors by
-- their commit name; the auto matcher resolves most of them through email,
-- pinyin and prefix rules, and this table records the corrections an admin
-- makes by hand so every board (code activity, workload, platform) reads the
-- same attribution. author_key is the normalized git author name; user_id is
-- the bound member's user id.
CREATE TABLE IF NOT EXISTS repository_code_author_binding (
    workspace_id uuid NOT NULL,
    author_key text NOT NULL,
    author_name text NOT NULL DEFAULT '',
    user_id uuid NOT NULL,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, author_key)
);
