-- Native DingTalk app connection (VTX-255).
-- Credentials (client_secret, access_token, refresh_token) are sealed with
-- MULTICA_APPS_SECRET_KEY and never leave the server; agents reach DingTalk
-- through the Multica Apps gateway, which proxies DingTalk MCP services with
-- the connected user's token.

CREATE TABLE IF NOT EXISTS dingtalk_app_connection (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    app_slug           TEXT NOT NULL DEFAULT 'dingtalk',
    scope              TEXT NOT NULL CHECK (scope IN ('team', 'personal')),
    owner_id           UUID NOT NULL,
    workspace_id       UUID NOT NULL,
    connected_by       UUID NOT NULL,
    auth_mode          TEXT NOT NULL DEFAULT 'mcp_cli'
        CHECK (auth_mode IN ('mcp_cli', 'manual_app')),
    client_id          TEXT NOT NULL DEFAULT '',
    -- Sealed with MULTICA_APPS_SECRET_KEY; only set for manual_app.
    client_secret      BYTEA,
    access_token       BYTEA,
    refresh_token      BYTEA,
    expires_at         TIMESTAMPTZ,
    refresh_expires_at TIMESTAMPTZ,
    corp_id            TEXT NOT NULL DEFAULT '',
    corp_name          TEXT NOT NULL DEFAULT '',
    user_id            TEXT NOT NULL DEFAULT '',
    account_name       TEXT NOT NULL DEFAULT '',
    status             TEXT NOT NULL DEFAULT 'pending_auth'
        CHECK (status IN ('pending_auth', 'active', 'expired', 'revoked')),
    connected_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at       TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    auth_version       BIGINT NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_dingtalk_app_connection_owner_ws
    ON dingtalk_app_connection (scope, owner_id, app_slug, workspace_id);

CREATE INDEX IF NOT EXISTS idx_dingtalk_app_connection_workspace
    ON dingtalk_app_connection (workspace_id);
