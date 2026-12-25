-- What the members of one workspace did, per person and day, for the Member
-- activity tab (VERT-FEAT-15). One query per measure, each driven from the
-- workspace, so a slow or failing one is reported alone. Days are cut in the
-- viewer's time zone. Rows for people outside the roster (former members and
-- the workspace service account) are dropped by the handler.

-- name: ListMemberActivityPeople :many
SELECT m.user_id, u.name, u.avatar_url
FROM member m JOIN "user" u ON u.id = m.user_id
WHERE m.workspace_id = @workspace_id::uuid AND u.kind = 'human'
ORDER BY u.name, m.user_id;

-- name: CountMemberActivityChats :many
-- Chats a person opened and then wrote in. A group channel's session names the
-- person who installed the channel as its creator, so it is nobody's chat.
SELECT cs.creator_id AS user_id,
       to_char(cs.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS total
FROM chat_session cs
LEFT JOIN channel_chat_session_binding b ON b.chat_session_id = cs.id
WHERE cs.workspace_id = @workspace_id::uuid
  AND cs.created_at >= @since::timestamptz AND cs.created_at < @until::timestamptz
  AND b.chat_type IS DISTINCT FROM 'group'
  AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR
       NOT (COALESCE(cs.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
  AND EXISTS (
      SELECT 1 FROM chat_message m
      LEFT JOIN agent_task_queue t ON t.id = m.task_id
      LEFT JOIN channel_task_delivery d ON d.task_id = m.task_id
      WHERE m.chat_session_id = cs.id AND m.role = 'user' AND m.message_kind = 'message'
        AND m.wakeup_id IS NULL
        AND COALESCE(t.context->>'chat_input_actor_type', 'member') = 'member'
        AND (NOT m.channel_ingested OR COALESCE(b.chat_type, d.chat_type, 'group') = 'p2p'))
GROUP BY 1, 2;

-- name: CountMemberActivityMessages :many
-- Messages people wrote. message_kind leaves out wakeups, the onboarding
-- kickoff and channel commands; the task's input stamp leaves out messages an
-- agent sent through the chat API. The sender of a group channel's message is
-- not stored, so from_group rows must not be credited to user_id. A channel
-- message whose chat type is no longer known counts as one of those.
SELECT cs.creator_id AS user_id,
       to_char(m.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       (m.channel_ingested AND COALESCE(b.chat_type, d.chat_type, 'group') <> 'p2p')::boolean AS from_group,
       count(*)::bigint AS total
FROM chat_session cs
JOIN chat_message m ON m.chat_session_id = cs.id
LEFT JOIN channel_chat_session_binding b ON b.chat_session_id = cs.id
LEFT JOIN channel_task_delivery d ON d.task_id = m.task_id
LEFT JOIN agent_task_queue t ON t.id = m.task_id
WHERE cs.workspace_id = @workspace_id::uuid
  AND m.created_at >= @since::timestamptz AND m.created_at < @until::timestamptz
  AND m.role = 'user' AND m.message_kind = 'message' AND m.wakeup_id IS NULL
  AND COALESCE(t.context->>'chat_input_actor_type', 'member') = 'member'
  AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR
       NOT (COALESCE(cs.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
GROUP BY 1, 2, 3;

-- name: CountMemberActivityIssues :many
SELECT i.creator_id AS user_id,
       to_char(i.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS total
FROM issue i
WHERE i.workspace_id = @workspace_id::uuid AND i.creator_type = 'member'
  AND i.created_at >= @since::timestamptz AND i.created_at < @until::timestamptz
  AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR
       NOT (COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
GROUP BY 1, 2;

-- name: CountMemberActivityComments :many
SELECT c.author_id AS user_id,
       to_char(c.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS total
FROM comment c JOIN issue i ON i.id = c.issue_id
WHERE c.workspace_id = @workspace_id::uuid
  AND c.author_type = 'member' AND c.deleted_at IS NULL
  AND c.created_at >= @since::timestamptz AND c.created_at < @until::timestamptz
  AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR
       NOT (COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
GROUP BY 1, 2;
