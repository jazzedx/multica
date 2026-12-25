-- A member who leaves and rejoins must explicitly opt in again.
CREATE TABLE IF NOT EXISTS repository_watch (
    workspace_id UUID NOT NULL,
    repository_id TEXT NOT NULL,
    member_id UUID NOT NULL,
    is_owner BOOLEAN NOT NULL DEFAULT FALSE,
    preference TEXT NOT NULL DEFAULT 'auto' CHECK (preference IN ('auto','on','off')),
    branches TEXT[] NOT NULL DEFAULT ARRAY['main','master','develop','dev','vertex-dev'],
    email BOOLEAN NOT NULL DEFAULT FALSE,
    lark BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seen TEXT[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (workspace_id, repository_id, member_id)
);
