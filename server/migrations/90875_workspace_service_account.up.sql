-- The workspace's service account. A row exists while the workspace setting
-- "create a service account" is on; turning it off deletes the row together
-- with the account's membership and credentials.
CREATE TABLE IF NOT EXISTS workspace_service_account (
    workspace_id UUID PRIMARY KEY,
    user_id UUID NOT NULL,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
