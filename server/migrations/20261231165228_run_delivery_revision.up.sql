-- Issue writes serialize new revisions and their receipts. No backfill:
-- a historical task without evidence must stay unverified.
CREATE TABLE IF NOT EXISTS run_delivery_revision (
    workspace_id uuid NOT NULL,
    issue_id uuid NOT NULL,
    task_id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    kind text NOT NULL CHECK (kind IN ('delivery','receipt','review','technical','release','online')),
    author_type text NOT NULL CHECK (author_type IN ('agent','member')),
    author_id uuid NOT NULL,
    request_id uuid NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id, issue_id, task_id, revision, kind)
);
