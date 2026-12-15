-- Admin chat-history browsing (VTX-94). Owners/admins read every session in
-- the workspace instead of only their own, narrowed by creator, activity
-- window and a keyword that matches the session title or any message body.
--
-- The "chat records" a human means by a time range are the conversation's
-- activity, not its creation: last_activity_at is the latest visible message,
-- falling back to the session's updated_at for an empty one. Filtering on it
-- keeps an old thread that was answered today inside a "today" window.

-- name: ListAdminChatSessions :many
SELECT cs.id,
       cs.workspace_id,
       cs.agent_id,
       cs.creator_id,
       cs.project_id,
       cs.title,
       cs.status,
       cs.created_at,
       cs.updated_at,
       u.name AS creator_name,
       u.email AS creator_email,
       a.name AS agent_name,
       lm.content AS last_message_content,
       lm.role AS last_message_role,
       lm.created_at AS last_message_at,
       COALESCE(lm.created_at, cs.updated_at) AS last_activity_at,
       (SELECT count(*)::int
          FROM chat_message m
         WHERE m.chat_session_id = cs.id
           AND m.message_kind NOT IN ('channel_command', 'onboarding_kickoff')) AS message_count,
       COALESCE(match.content, '') AS match_content,
       COALESCE(match.role, '') AS match_role,
       match.created_at AS match_at,
       count(*) OVER ()::int AS total_count
FROM chat_session cs
JOIN "user" u ON u.id = cs.creator_id
JOIN agent a ON a.id = cs.agent_id
LEFT JOIN LATERAL (
  SELECT m.content, m.role, m.created_at
    FROM chat_message m
   WHERE m.chat_session_id = cs.id
     AND m.message_kind NOT IN ('channel_command', 'onboarding_kickoff')
   ORDER BY m.created_at DESC, m.id DESC
   LIMIT 1
) lm ON true
LEFT JOIN LATERAL (
  SELECT m.content, m.role, m.created_at
    FROM chat_message m
   WHERE m.chat_session_id = cs.id
     AND m.message_kind NOT IN ('channel_command', 'onboarding_kickoff')
     AND sqlc.narg('search_pattern')::text IS NOT NULL
     AND m.content ILIKE sqlc.narg('search_pattern')::text ESCAPE '\'
   ORDER BY m.created_at ASC, m.id ASC
   LIMIT 1
) match ON true
WHERE cs.workspace_id = sqlc.arg('workspace_id')::uuid
  -- A session with no visible message is not a chat record anyone can read.
  AND EXISTS (
    SELECT 1
      FROM chat_message visible
     WHERE visible.chat_session_id = cs.id
       AND visible.message_kind NOT IN ('channel_command', 'onboarding_kickoff')
  )
  AND (sqlc.narg('creator_id')::uuid IS NULL OR cs.creator_id = sqlc.narg('creator_id')::uuid)
  AND (sqlc.narg('from_time')::timestamptz IS NULL
       OR COALESCE(lm.created_at, cs.updated_at) >= sqlc.narg('from_time')::timestamptz)
  AND (sqlc.narg('to_time')::timestamptz IS NULL
       OR COALESCE(lm.created_at, cs.updated_at) <= sqlc.narg('to_time')::timestamptz)
  AND (
    sqlc.narg('search_pattern')::text IS NULL
    OR cs.title ILIKE sqlc.narg('search_pattern')::text ESCAPE '\'
    OR EXISTS (
      SELECT 1
        FROM chat_message hit
       WHERE hit.chat_session_id = cs.id
         AND hit.message_kind NOT IN ('channel_command', 'onboarding_kickoff')
         AND hit.content ILIKE sqlc.narg('search_pattern')::text ESCAPE '\'
    )
  )
ORDER BY COALESCE(lm.created_at, cs.updated_at) DESC, cs.id DESC
LIMIT sqlc.arg('page_limit')::int OFFSET sqlc.arg('page_offset')::int;

-- name: CountAdminChatSessionsByCreator :many
-- Per-user facet for the admin browser's user filter (VTX-94): how many
-- conversations each member owns under the CURRENT time and keyword filters.
-- The creator filter is deliberately absent so every option in the dropdown
-- carries its own count while one of them is selected.
SELECT cs.creator_id,
       count(*)::int AS session_count
FROM chat_session cs
LEFT JOIN LATERAL (
  SELECT m.created_at
    FROM chat_message m
   WHERE m.chat_session_id = cs.id
     AND m.message_kind NOT IN ('channel_command', 'onboarding_kickoff')
   ORDER BY m.created_at DESC, m.id DESC
   LIMIT 1
) lm ON true
WHERE cs.workspace_id = sqlc.arg('workspace_id')::uuid
  AND EXISTS (
    SELECT 1
      FROM chat_message visible
     WHERE visible.chat_session_id = cs.id
       AND visible.message_kind NOT IN ('channel_command', 'onboarding_kickoff')
  )
  AND (sqlc.narg('from_time')::timestamptz IS NULL
       OR COALESCE(lm.created_at, cs.updated_at) >= sqlc.narg('from_time')::timestamptz)
  AND (sqlc.narg('to_time')::timestamptz IS NULL
       OR COALESCE(lm.created_at, cs.updated_at) <= sqlc.narg('to_time')::timestamptz)
  AND (
    sqlc.narg('search_pattern')::text IS NULL
    OR cs.title ILIKE sqlc.narg('search_pattern')::text ESCAPE '\'
    OR EXISTS (
      SELECT 1
        FROM chat_message hit
       WHERE hit.chat_session_id = cs.id
         AND hit.message_kind NOT IN ('channel_command', 'onboarding_kickoff')
         AND hit.content ILIKE sqlc.narg('search_pattern')::text ESCAPE '\'
    )
  )
GROUP BY cs.creator_id;

-- name: ListAdminChatSessionMessages :many
-- One session's transcript for an admin reader. Unlike the owner-facing
-- ListChatMessages this applies no creator gate and no pending-turn rewrite:
-- an administrator reviewing another person's conversation needs the rows as
-- they were written. Empty result is indistinguishable from a missing session,
-- so callers check the session first.
SELECT m.*
FROM chat_message m
JOIN chat_session cs ON cs.id = m.chat_session_id
WHERE m.chat_session_id = sqlc.arg('chat_session_id')::uuid
  AND cs.workspace_id = sqlc.arg('workspace_id')::uuid
  AND m.message_kind NOT IN ('channel_command', 'onboarding_kickoff')
  AND (sqlc.narg('before_created_at')::timestamptz IS NULL
       OR (m.created_at, m.id) < (sqlc.narg('before_created_at')::timestamptz, sqlc.narg('before_id')::uuid))
ORDER BY m.created_at DESC, m.id DESC
LIMIT sqlc.arg('page_limit')::int;

-- name: CountAdminChatSessionMessages :one
-- Messages visible to the admin reader in one session, for the transcript
-- header's "N messages" and to tell a short page from the last page.
SELECT count(*)::int
FROM chat_message m
JOIN chat_session cs ON cs.id = m.chat_session_id
WHERE m.chat_session_id = sqlc.arg('chat_session_id')::uuid
  AND cs.workspace_id = sqlc.arg('workspace_id')::uuid
  AND m.message_kind NOT IN ('channel_command', 'onboarding_kickoff');
