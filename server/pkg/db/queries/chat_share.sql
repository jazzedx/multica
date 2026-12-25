-- name: ListChatShareMessages :many
-- Never accept transcript text, roles or ordering from the caller.
SELECT m.id, m.role, m.content
FROM chat_message m JOIN chat_session cs ON cs.id = m.chat_session_id
WHERE cs.workspace_id = @workspace_id AND cs.id = @chat_session_id
  AND m.id = ANY(@message_ids::uuid[]) AND m.role IN ('user', 'assistant')
  AND m.message_kind = 'message' AND m.failure_reason IS NULL
  AND NOT m.channel_ingested AND m.channel_media_pending_until IS NULL
  AND btrim(m.content) <> ''
ORDER BY m.created_at, m.id;

-- name: CreateChatShare :one
-- Serialize with session deletion and member removal. A fresh membership
-- never inherits a departed creator's links.
WITH expired AS (
    DELETE FROM chat_share WHERE workspace_id = @workspace_id
      AND chat_session_id = @chat_session_id AND expires_at <= now()
)
INSERT INTO chat_share (workspace_id, chat_session_id, creator_id, member_id, agent_id, project_id, message_ids, fingerprint, expires_at)
SELECT cs.workspace_id, cs.id, cs.creator_id, m.id, cs.agent_id, cs.project_id,
       @message_ids::uuid[], @fingerprint, now() + make_interval(days => @days::int)
FROM chat_session cs JOIN member m ON m.workspace_id = cs.workspace_id AND m.user_id = cs.creator_id
WHERE cs.workspace_id = @workspace_id AND cs.id = @chat_session_id AND cs.creator_id = @creator_id
  AND m.id = @member_id AND cs.agent_id = @agent_id AND cs.project_id IS NOT DISTINCT FROM sqlc.narg('project_id')::uuid
FOR KEY SHARE OF m, cs
RETURNING id, created_at, expires_at, cardinality(message_ids)::int AS message_count;

-- name: GetLiveChatShare :one
SELECT s.* FROM chat_share s
JOIN chat_session cs ON cs.id = s.chat_session_id AND cs.workspace_id = s.workspace_id
  AND cs.creator_id = s.creator_id AND cs.agent_id = s.agent_id
  AND cs.project_id IS NOT DISTINCT FROM s.project_id
JOIN member m ON m.id = s.member_id AND m.workspace_id = s.workspace_id AND m.user_id = s.creator_id
JOIN "user" u ON u.id = s.creator_id AND u.kind = 'human' AND u.deleted_at IS NULL
WHERE s.workspace_id = @workspace_id AND s.id = @id AND s.expires_at > now()
  AND m.role IN ('owner','admin','member');

-- name: ListChatShares :many
SELECT id, created_at, expires_at, cardinality(message_ids)::int AS message_count
FROM chat_share WHERE workspace_id = @workspace_id AND chat_session_id = @chat_session_id
  AND creator_id = @creator_id AND member_id = @member_id AND expires_at > now()
ORDER BY created_at DESC, id;

-- name: RevokeChatShare :execrows
DELETE FROM chat_share WHERE workspace_id = @workspace_id AND chat_session_id = @chat_session_id
  AND id = @id AND creator_id = @creator_id;

-- name: DeleteChatSharesBySession :exec
DELETE FROM chat_share WHERE workspace_id = @workspace_id AND chat_session_id = @chat_session_id;

-- name: DeleteChatSharesByCreator :exec
DELETE FROM chat_share WHERE workspace_id = @workspace_id AND creator_id = @creator_id;
