-- =====================
-- Native DingTalk app connections (VTX-255)
-- =====================

-- name: UpsertDingTalkAppCredentials :one
-- Stores the app identity a connection authorizes against. For the built-in
-- CLI client this is the public client ID; for a self-built app it is the
-- caller's AppKey plus the sealed AppSecret. Reusing the same app keeps an
-- active account; switching apps or modes drops tokens, bumps auth_version so
-- authorizations begun against the old app cannot land, and marks the row
-- pending_auth until the user authorizes via Device Flow.
INSERT INTO dingtalk_app_connection (
    app_slug, scope, owner_id, workspace_id, connected_by,
    auth_mode, client_id, client_secret, status
) VALUES (
    $1, $2, $3, $4, $5,
    $6, $7, $8, 'pending_auth'
)
ON CONFLICT (scope, owner_id, app_slug, workspace_id) DO UPDATE SET
    connected_by  = EXCLUDED.connected_by,
    auth_mode     = EXCLUDED.auth_mode,
    client_id     = EXCLUDED.client_id,
    client_secret = EXCLUDED.client_secret,
    access_token  = CASE WHEN dingtalk_app_connection.auth_mode = EXCLUDED.auth_mode AND dingtalk_app_connection.client_id = EXCLUDED.client_id THEN dingtalk_app_connection.access_token ELSE NULL END,
    refresh_token = CASE WHEN dingtalk_app_connection.auth_mode = EXCLUDED.auth_mode AND dingtalk_app_connection.client_id = EXCLUDED.client_id THEN dingtalk_app_connection.refresh_token ELSE NULL END,
    expires_at    = CASE WHEN dingtalk_app_connection.auth_mode = EXCLUDED.auth_mode AND dingtalk_app_connection.client_id = EXCLUDED.client_id THEN dingtalk_app_connection.expires_at ELSE NULL END,
    refresh_expires_at = CASE WHEN dingtalk_app_connection.auth_mode = EXCLUDED.auth_mode AND dingtalk_app_connection.client_id = EXCLUDED.client_id THEN dingtalk_app_connection.refresh_expires_at ELSE NULL END,
    status        = CASE WHEN dingtalk_app_connection.auth_mode = EXCLUDED.auth_mode AND dingtalk_app_connection.client_id = EXCLUDED.client_id AND dingtalk_app_connection.status = 'active' THEN 'active' ELSE 'pending_auth' END,
    auth_version  = CASE WHEN dingtalk_app_connection.auth_mode = EXCLUDED.auth_mode AND dingtalk_app_connection.client_id = EXCLUDED.client_id THEN dingtalk_app_connection.auth_version ELSE dingtalk_app_connection.auth_version + 1 END,
    updated_at    = now()
RETURNING *;

-- name: ActivateDingTalkAppConnection :one
-- Device Flow write-back. It lands only on the connection version, app mode
-- and client the authorization started from, and never on a revoked row.
UPDATE dingtalk_app_connection
SET access_token       = $2,
    refresh_token      = $3,
    expires_at         = $4,
    refresh_expires_at = $5,
    corp_id            = CASE WHEN sqlc.arg('corp_id')::text <> '' THEN sqlc.arg('corp_id')::text ELSE corp_id END,
    corp_name          = CASE WHEN sqlc.arg('corp_name')::text <> '' THEN sqlc.arg('corp_name')::text ELSE corp_name END,
    user_id            = CASE WHEN sqlc.arg('user_id')::text <> '' THEN sqlc.arg('user_id')::text ELSE user_id END,
    account_name       = CASE WHEN sqlc.arg('account_name')::text <> '' THEN sqlc.arg('account_name')::text ELSE account_name END,
    status             = 'active',
    auth_version       = auth_version + 1,
    connected_at       = now(),
    updated_at         = now()
WHERE id = $1
  AND auth_version = sqlc.arg('auth_version')::bigint
  AND client_id = sqlc.arg('client_id')::text
  AND auth_mode = sqlc.arg('auth_mode')::text
  AND status <> 'revoked'
  AND (auth_mode <> 'manual_app' OR client_secret IS NOT NULL)
RETURNING *;

-- name: GetDingTalkAppConnectionForScope :one
SELECT * FROM dingtalk_app_connection
WHERE app_slug = $1 AND scope = $2 AND owner_id = $3 AND workspace_id = $4
LIMIT 1;

-- name: GetActiveDingTalkAppConnection :one
SELECT * FROM dingtalk_app_connection
WHERE app_slug = $1 AND scope = $2 AND owner_id = $3 AND workspace_id = $4 AND status = 'active'
LIMIT 1;

-- name: ListDingTalkAppConnectionsForOwner :many
SELECT * FROM dingtalk_app_connection
WHERE scope = $1 AND owner_id = $2 AND workspace_id = $3 AND status IN ('active', 'expired')
ORDER BY connected_at DESC;

-- name: GetDingTalkAppConnectionForOwner :one
SELECT * FROM dingtalk_app_connection
WHERE id = $1 AND scope = $2 AND owner_id = $3;

-- name: GetDingTalkAppConnection :one
SELECT * FROM dingtalk_app_connection
WHERE id = $1;

-- name: LockDingTalkAppConnection :one
-- Serializes token refresh: DingTalk refresh tokens rotate on use.
SELECT * FROM dingtalk_app_connection
WHERE id = $1
FOR UPDATE;

-- name: UpdateDingTalkAppConnectionTokens :exec
UPDATE dingtalk_app_connection
SET access_token       = $2,
    refresh_token      = $3,
    expires_at         = $4,
    refresh_expires_at = $5,
    updated_at         = now()
WHERE id = $1;

-- name: SetDingTalkAppConnectionStatus :exec
-- Expired drops tokens (keeps the app identity so reconnect skips setup);
-- revoked drops all secrets and bumps auth_version so no authorization started
-- before the revoke can activate the row again.
UPDATE dingtalk_app_connection
SET status             = $2,
    client_secret      = CASE WHEN $2::text = 'revoked' THEN NULL ELSE client_secret END,
    access_token       = CASE WHEN $2::text = 'active' THEN access_token ELSE NULL END,
    refresh_token      = CASE WHEN $2::text = 'active' THEN refresh_token ELSE NULL END,
    expires_at         = CASE WHEN $2::text = 'active' THEN expires_at ELSE NULL END,
    refresh_expires_at = CASE WHEN $2::text = 'active' THEN refresh_expires_at ELSE NULL END,
    auth_version       = CASE WHEN $2::text = 'revoked' THEN auth_version + 1 ELSE auth_version END,
    updated_at         = now()
WHERE id = $1
  AND (status <> 'revoked' OR $2::text = 'revoked');

-- name: ExpireDingTalkAppConnection :execrows
-- Marks the account expired after DingTalk rejected a freshly refreshed token.
UPDATE dingtalk_app_connection
SET status             = 'expired',
    access_token       = NULL,
    refresh_token      = NULL,
    expires_at         = NULL,
    refresh_expires_at = NULL,
    updated_at         = now()
WHERE id = $1
  AND status = 'active'
  AND auth_version = $2
  AND access_token = $3;

-- name: TouchDingTalkAppConnection :exec
UPDATE dingtalk_app_connection
SET last_used_at = now()
WHERE id = $1;
