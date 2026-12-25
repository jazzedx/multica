-- Project-scoped task order shared by the workspace project tree and the
-- delivery board drill-down. No foreign keys: issue delete, issue project
-- change, project delete and workspace delete clean the rows up in
-- application code (same transaction).

CREATE TABLE project_issue_order (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    project_id   UUID NOT NULL,
    issue_id     UUID NOT NULL,
    pinned_rank  INTEGER,
    manual_rank  BIGINT,
    pinned_at    TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT project_issue_order_pinned_rank_check CHECK (pinned_rank IS NULL OR pinned_rank > 0),
    CONSTRAINT project_issue_order_project_issue_key UNIQUE (project_id, issue_id)
);
