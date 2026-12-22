-- name: GrantAgentEditor :execrows
INSERT INTO agent_editor (workspace_id, agent_id, owner_id, member_id, user_id)
SELECT m.workspace_id, @agent_id, @owner_id, m.id, m.user_id
FROM member m JOIN "user" u ON u.id = m.user_id
WHERE m.workspace_id = @workspace_id AND m.user_id = @user_id
  AND m.role = 'member' AND u.kind = 'human' AND u.deleted_at IS NULL
ON CONFLICT (workspace_id, agent_id, user_id)
DO UPDATE SET member_id = EXCLUDED.member_id, owner_id = EXCLUDED.owner_id, created_at = now();

-- name: RevokeAgentEditor :exec
DELETE FROM agent_editor
WHERE workspace_id = @workspace_id AND agent_id = @agent_id AND user_id = @user_id;

-- name: RevokeMemberAgentEditors :exec
DELETE FROM agent_editor
WHERE workspace_id = @workspace_id AND (user_id = @user_id OR owner_id = @user_id);

-- name: PruneAgentEditors :exec
DELETE FROM agent_editor e
WHERE e.workspace_id = @workspace_id AND e.agent_id = @agent_id
AND NOT EXISTS (
    SELECT 1 FROM agent_invocation_target t
    WHERE t.agent_id = e.agent_id AND (
        (t.target_type = 'workspace' AND t.target_id = e.workspace_id)
        OR (t.target_type = 'member' AND t.target_id = e.user_id)
    )
);

-- name: ListAgentEditorIDs :many
SELECT e.user_id FROM agent_editor e
JOIN member m ON m.id = e.member_id AND m.user_id = e.user_id AND m.workspace_id = e.workspace_id
JOIN "user" u ON u.id = m.user_id
WHERE e.workspace_id = @workspace_id AND e.agent_id = @agent_id AND e.owner_id = @owner_id
  AND m.role = 'member' AND u.kind = 'human' AND u.deleted_at IS NULL
ORDER BY e.created_at, e.user_id;

-- name: ListOwnedAgentEditors :many
-- The list shows only explicit grants on originals owned by the caller.
-- Recheck the live audience as well as the membership that received each grant.
SELECT e.agent_id, e.user_id FROM agent_editor e
JOIN agent a ON a.id = e.agent_id AND a.workspace_id = e.workspace_id AND a.owner_id = e.owner_id
JOIN member m ON m.id = e.member_id AND m.user_id = e.user_id AND m.workspace_id = e.workspace_id
JOIN "user" u ON u.id = m.user_id
WHERE e.workspace_id = @workspace_id AND e.owner_id = @owner_id AND e.user_id <> e.owner_id
  AND a.kind = 'user' AND a.archived_at IS NULL AND a.system_key IS NULL
  AND a.definition_source_id IS NULL AND a.permission_mode = 'public_to'
  AND m.role = 'member' AND u.kind = 'human' AND u.deleted_at IS NULL
  AND EXISTS (
      SELECT 1 FROM agent_invocation_target t
      WHERE t.agent_id = e.agent_id AND (
          (t.target_type = 'workspace' AND t.target_id = e.workspace_id)
          OR (t.target_type = 'member' AND t.target_id = e.user_id)
      )
  )
ORDER BY e.agent_id, e.created_at, e.user_id;

-- name: ListEditorSkillBindings :many
SELECT skill_id, enabled FROM agent_skill WHERE agent_id = $1 ORDER BY skill_id;

-- name: RecordAgentEditorRevision :exec
INSERT INTO agent_editor_revision (workspace_id, agent_id, owner_id, actor_id, fields, previous)
VALUES ($1, $2, $3, $4, $5, $6);

-- name: TrimAgentEditorRevisions :exec
DELETE FROM agent_editor_revision r WHERE r.workspace_id = @workspace_id AND r.agent_id = @agent_id
AND r.id IN (
    SELECT v.id FROM agent_editor_revision v WHERE v.workspace_id = @workspace_id AND v.agent_id = @agent_id
    ORDER BY v.created_at DESC, v.id DESC OFFSET 30
);

-- name: ListAgentEditorRevisions :many
SELECT id, actor_id, fields, created_at FROM agent_editor_revision
WHERE workspace_id = @workspace_id AND agent_id = @agent_id AND owner_id = @owner_id
ORDER BY created_at DESC, id DESC LIMIT 30;

-- name: GetAgentEditorRevision :one
SELECT * FROM agent_editor_revision
WHERE workspace_id = @workspace_id AND agent_id = @agent_id AND owner_id = @owner_id AND id = @id;
