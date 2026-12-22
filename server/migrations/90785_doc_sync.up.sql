-- One-way external knowledge base sync: a source names one remote wiki
-- (ONES Wiki or Confluence) reachable through a workspace relay, the run
-- table records each sync attempt, and the link table remembers which local
-- doc or folder mirrors which remote page so later runs update in place.
CREATE TABLE IF NOT EXISTS doc_sync_source (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
    provider TEXT NOT NULL CHECK (provider IN ('ones', 'confluence')),
    relay_id UUID NOT NULL,
    mcp_server_id UUID NOT NULL,
    remote_space TEXT NOT NULL DEFAULT '' CHECK (char_length(remote_space) <= 200),
    remote_root_id TEXT NOT NULL DEFAULT '' CHECK (char_length(remote_root_id) <= 200),
    target_folder_id UUID,
    options JSONB NOT NULL DEFAULT '{}'::jsonb,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_by_type TEXT NOT NULL CHECK (created_by_type IN ('member', 'agent')),
    created_by_id UUID NOT NULL,
    last_run_at TIMESTAMPTZ,
    last_status TEXT CHECK (last_status IN ('running', 'succeeded', 'partial', 'failed')),
    last_error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS doc_sync_run (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    source_id UUID NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
    docs_created INTEGER NOT NULL DEFAULT 0,
    docs_updated INTEGER NOT NULL DEFAULT 0,
    docs_deleted INTEGER NOT NULL DEFAULT 0,
    folders_created INTEGER NOT NULL DEFAULT 0,
    folders_deleted INTEGER NOT NULL DEFAULT 0,
    assets_skipped INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS doc_sync_link (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    source_id UUID NOT NULL,
    external_id TEXT NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 400),
    external_parent_id TEXT NOT NULL DEFAULT '' CHECK (char_length(external_parent_id) <= 400),
    kind TEXT NOT NULL CHECK (kind IN ('folder', 'doc')),
    local_id UUID NOT NULL,
    title TEXT NOT NULL DEFAULT '' CHECK (char_length(title) <= 300),
    content_hash TEXT NOT NULL DEFAULT '' CHECK (char_length(content_hash) <= 128),
    remote_updated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
