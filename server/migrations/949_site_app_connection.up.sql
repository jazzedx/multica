-- Native site app connections (VTX-282): Ones, Confluence and SonarQube.
-- A member signs in with the site address and their domain account; the
-- server creates the service tokens and keeps every secret sealed with
-- MULTICA_APPS_SECRET_KEY. relay_id is the workspace relay station that
-- forwards requests to the site when set; NULL means the server calls the
-- site directly.

CREATE TABLE IF NOT EXISTS site_app_connection (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    app_slug        TEXT NOT NULL CHECK (app_slug IN ('ones', 'confluence', 'sonarqube')),
    scope           TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal')),
    owner_id        UUID NOT NULL,
    workspace_id    UUID NOT NULL,
    connected_by    UUID NOT NULL,
    site_url        TEXT NOT NULL,
    username        TEXT NOT NULL,
    -- Sealed with MULTICA_APPS_SECRET_KEY.
    password        BYTEA,
    mcp_token       BYTEA,
    api_key         BYTEA,
    access_token    BYTEA,
    relay_id        UUID,
    status          TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'expired', 'revoked')),
    auth_version    BIGINT NOT NULL DEFAULT 1,
    connected_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
