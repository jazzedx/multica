-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- Relations between issues suggested when creating a task or added by hand
-- (VTX-447). No foreign keys: issue delete and workspace delete clean the rows
-- up in application code (see DeleteIssue and workspace_delete.sql).
CREATE TABLE IF NOT EXISTS issue_relation_link (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    issue_id UUID NOT NULL,
    target_issue_id UUID NOT NULL,
    relation_type TEXT NOT NULL CHECK (relation_type IN ('duplicate', 'related', 'parent', 'dependency')),
    reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL CHECK (source IN ('suggestion', 'manual')),
    created_by_type TEXT NOT NULL CHECK (created_by_type IN ('member', 'agent')),
    created_by_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (issue_id <> target_issue_id)
);
