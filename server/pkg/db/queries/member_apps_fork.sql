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

-- name: LockMemberRoleForAppConnection :one
-- Read the role in the statement that takes the lock. The member revocation
-- locks this row FOR UPDATE before it deletes the member's accounts, so an
-- account saved after this lock is either deleted by a later revocation or
-- refused because an earlier one has committed.
SELECT role FROM member
WHERE workspace_id = sqlc.arg('workspace_id') AND user_id = sqlc.arg('user_id')
FOR KEY SHARE;
