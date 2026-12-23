-- Company-wide usage (VTX-310): the member activity of every workspace in the
-- instance, for the company admins of the admin workspace. Same definitions as
-- dashboard_member_activity.sql, with "workspace = one" widened to "workspace
-- in the set", grouped per workspace so the handler can fold them. No
-- hidden_project_ids: the company view counts every project, counts only.

-- name: ListCompanyWorkspaces :many
SELECT w.id, w.name, w.slug,
       (SELECT count(*)::bigint
        FROM member m JOIN "user" u ON u.id = m.user_id
        WHERE m.workspace_id = w.id AND u.kind = 'human') AS members,
       w.created_at
FROM workspace w
ORDER BY w.created_at, w.id;

-- name: ListCompanyMemberActivityChats :many
-- Chats a person opened and then wrote in. A group channel's session names the
-- person who installed the channel as its creator, so it is nobody's chat.
SELECT cs.workspace_id,
       cs.creator_id AS user_id,
       to_char(cs.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS total
FROM chat_session cs
LEFT JOIN channel_chat_session_binding b ON b.chat_session_id = cs.id
JOIN member mem ON mem.workspace_id = cs.workspace_id AND mem.user_id = cs.creator_id
JOIN "user" u ON u.id = mem.user_id AND u.kind = 'human'
WHERE cs.workspace_id = ANY(@workspace_ids::uuid[])
  AND cs.created_at >= @since::timestamptz AND cs.created_at < @until::timestamptz
  AND b.chat_type IS DISTINCT FROM 'group'
  AND EXISTS (
      SELECT 1 FROM chat_message m
      LEFT JOIN agent_task_queue t ON t.id = m.task_id
      LEFT JOIN channel_task_delivery d ON d.task_id = m.task_id
      WHERE m.chat_session_id = cs.id AND m.role = 'user' AND m.message_kind = 'message'
        AND m.wakeup_id IS NULL
        AND COALESCE(t.context->>'chat_input_actor_type', 'member') = 'member'
        AND (NOT m.channel_ingested OR COALESCE(b.chat_type, d.chat_type, 'group') = 'p2p'))
GROUP BY 1, 2, 3;

-- name: ListCompanyMemberActivityMessages :many
-- Messages people wrote. message_kind leaves out wakeups, the onboarding
-- kickoff and channel commands; the task's input stamp leaves out messages an
-- agent sent through the chat API. The sender of a group channel's message is
-- not stored, so from_group rows must not be credited to user_id. A channel
-- message whose chat type is no longer known counts as one of those.
SELECT cs.workspace_id,
       cs.creator_id AS user_id,
       to_char(m.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       (m.channel_ingested AND COALESCE(b.chat_type, d.chat_type, 'group') <> 'p2p')::boolean AS from_group,
       count(*)::bigint AS total
FROM chat_session cs
JOIN chat_message m ON m.chat_session_id = cs.id
LEFT JOIN channel_chat_session_binding b ON b.chat_session_id = cs.id
LEFT JOIN channel_task_delivery d ON d.task_id = m.task_id
LEFT JOIN agent_task_queue t ON t.id = m.task_id
JOIN member mem ON mem.workspace_id = cs.workspace_id AND mem.user_id = cs.creator_id
JOIN "user" u ON u.id = mem.user_id AND u.kind = 'human'
WHERE cs.workspace_id = ANY(@workspace_ids::uuid[])
  AND m.created_at >= @since::timestamptz AND m.created_at < @until::timestamptz
  AND m.role = 'user' AND m.message_kind = 'message' AND m.wakeup_id IS NULL
  AND COALESCE(t.context->>'chat_input_actor_type', 'member') = 'member'
GROUP BY 1, 2, 3, 4;

-- name: ListCompanyMemberActivityIssues :many
SELECT i.workspace_id,
       i.creator_id AS user_id,
       to_char(i.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS total
FROM issue i
JOIN member mem ON mem.workspace_id = i.workspace_id AND mem.user_id = i.creator_id
JOIN "user" u ON u.id = mem.user_id AND u.kind = 'human'
WHERE i.workspace_id = ANY(@workspace_ids::uuid[]) AND i.creator_type = 'member'
  AND i.created_at >= @since::timestamptz AND i.created_at < @until::timestamptz
GROUP BY 1, 2, 3;

-- name: ListCompanyMemberActivityComments :many
SELECT c.workspace_id,
       c.author_id AS user_id,
       to_char(c.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS total
FROM comment c
JOIN member mem ON mem.workspace_id = c.workspace_id AND mem.user_id = c.author_id
JOIN "user" u ON u.id = mem.user_id AND u.kind = 'human'
WHERE c.workspace_id = ANY(@workspace_ids::uuid[])
  AND c.author_type = 'member' AND c.deleted_at IS NULL
  AND c.created_at >= @since::timestamptz AND c.created_at < @until::timestamptz
GROUP BY 1, 2, 3;

-- name: ListUserWorkspaceRoles :many
-- The viewer's role in each workspace, to decide which detail rows link into
-- that workspace. Workspaces the viewer is not a member of are simply absent.
SELECT m.workspace_id, m.role
FROM member m
WHERE m.user_id = @user_id::uuid;

-- name: ListCompanyMemberUserIDs :many
-- Distinct people across all workspaces, for the company member count.
SELECT DISTINCT m.user_id
FROM member m JOIN "user" u ON u.id = m.user_id
WHERE u.kind = 'human';
