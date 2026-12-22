-- =====================
-- App accounts of a departing member
-- =====================

-- name: DeleteMemberAppConnections :exec
-- Deletes the personal app accounts a member connected in one workspace, with
-- their sealed credentials. Runs in the member revocation transaction, so a
-- re-invited member connects again instead of getting old access back. Team
-- accounts and the member's accounts in other workspaces stay. Composio and
-- OpenConnector accounts are not covered: their credentials live upstream, and
-- deleting only the local row would orphan them there.
WITH site_apps AS (
    DELETE FROM site_app_connection AS c
    WHERE c.scope = 'personal' AND c.owner_id = sqlc.arg('user_id') AND c.workspace_id = sqlc.arg('workspace_id')
),
dingtalk_apps AS (
    DELETE FROM dingtalk_app_connection AS c
    WHERE c.scope = 'personal' AND c.owner_id = sqlc.arg('user_id') AND c.workspace_id = sqlc.arg('workspace_id')
),
lark_apps AS (
    DELETE FROM lark_app_connection AS c
    WHERE c.scope = 'personal' AND c.owner_id = sqlc.arg('user_id') AND c.workspace_id = sqlc.arg('workspace_id')
)
DELETE FROM remote_app_connection AS c
WHERE c.scope = 'personal' AND c.owner_id = sqlc.arg('user_id') AND c.workspace_id = sqlc.arg('workspace_id');
