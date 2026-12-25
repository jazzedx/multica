-- =====================
-- Native site app connections (VTX-282)
-- =====================

-- name: UpsertSiteAppConnection :one
-- Stores one member's connection to a native site app. Re-connecting replaces
-- the site, account, sealed secrets and relay binding; the auth version bumps
-- so authorizations started against the previous binding cannot land.
INSERT INTO site_app_connection (
    app_slug, scope, owner_id, workspace_id, connected_by,
    site_url, username, password, mcp_token, api_key, access_token, relay_id, connection_mode,
    status
) VALUES (
    $1, $2, $3, $4, $5,
    $6, $7, $8, $9, $10, $11, $12, $13,
    'active'
)
ON CONFLICT (scope, owner_id, app_slug, workspace_id) DO UPDATE SET
    connected_by = EXCLUDED.connected_by,
    site_url     = EXCLUDED.site_url,
    username     = EXCLUDED.username,
    password     = EXCLUDED.password,
    mcp_token    = EXCLUDED.mcp_token,
    api_key      = EXCLUDED.api_key,
    access_token = EXCLUDED.access_token,
    relay_id     = EXCLUDED.relay_id,
    connection_mode = EXCLUDED.connection_mode,
    status       = 'active',
    auth_version = site_app_connection.auth_version + 1,
    connected_at = now(),
    updated_at   = now()
RETURNING *;

-- name: GetSiteAppConnectionForScope :one
SELECT * FROM site_app_connection
WHERE app_slug = $1 AND scope = $2 AND owner_id = $3 AND workspace_id = $4
LIMIT 1;

-- name: GetActiveSiteAppConnection :one
SELECT * FROM site_app_connection
WHERE app_slug = $1 AND scope = $2 AND owner_id = $3 AND workspace_id = $4 AND status = 'active'
LIMIT 1;

-- name: ListSiteAppConnectionsForOwner :many
SELECT * FROM site_app_connection
WHERE scope = $1 AND owner_id = $2 AND workspace_id = $3 AND status IN ('active', 'expired')
ORDER BY connected_at DESC;

-- name: GetSiteAppConnectionForOwner :one
SELECT * FROM site_app_connection
WHERE id = $1 AND scope = $2 AND owner_id = $3;

-- name: GetSiteAppConnection :one
SELECT * FROM site_app_connection
WHERE id = $1;

-- name: UpdateSiteAppConnectionTokens :exec
-- Stores tokens a call was issued, unless the account was disconnected or
-- connected again while the call ran.
UPDATE site_app_connection
SET mcp_token    = $2,
    api_key      = $3,
    access_token = $4,
    updated_at   = now()
WHERE id = $1
  AND status = 'active'
  AND auth_version = sqlc.arg(auth_version);

-- name: SetSiteAppConnectionStatus :exec
-- Revoking wipes every secret and bumps auth_version.
UPDATE site_app_connection
SET status       = $2,
    password     = CASE WHEN $2::text = 'active' THEN password ELSE NULL END,
    mcp_token    = CASE WHEN $2::text = 'active' THEN mcp_token ELSE NULL END,
    api_key      = CASE WHEN $2::text = 'active' THEN api_key ELSE NULL END,
    access_token = CASE WHEN $2::text = 'active' THEN access_token ELSE NULL END,
    auth_version = CASE WHEN $2::text = 'revoked' THEN auth_version + 1 ELSE auth_version END,
    updated_at   = now()
WHERE id = $1
  AND (status <> 'revoked' OR $2::text = 'revoked');

-- name: TouchSiteAppConnection :exec
UPDATE site_app_connection
SET last_used_at = now()
WHERE id = $1;
