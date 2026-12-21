-- The feedback handler is always a person. A linked issue assigned to an
-- agent (e.g. a dispatched agent task) must not replace the person already
-- handling the feedback, and an agent is never written as the handler.
CREATE OR REPLACE FUNCTION feedback_apply_primary(f experience_feedback, follow_status boolean, reopened boolean)
RETURNS experience_feedback LANGUAGE plpgsql AS $$
DECLARE
    target record;
    lifecycle text;
    current_type text := f.handler_type;
    current_id uuid := f.handler_id;
BEGIN
    f.handler_type := NULL;
    f.handler_id := NULL;
    IF f.linked_issue_id IS NULL THEN
        IF f.status IN ('in_progress', 'awaiting_verification') THEN
            f.status := 'accepted';
        END IF;
        RETURN f;
    END IF;

    -- Feedback is workspace-visible. A private project must never supply
    -- its assignee or its progress to workspace-wide lists or counters.
    SELECT i.assignee_type, i.assignee_id, i.status INTO target
    FROM issue i
    WHERE i.workspace_id = f.workspace_id AND i.id = f.linked_issue_id
      AND (i.project_id IS NULL OR EXISTS (
          SELECT 1 FROM project p WHERE p.id = i.project_id
            AND p.workspace_id = i.workspace_id AND p.visibility = 'workspace'
      ));
    IF NOT FOUND THEN
        RETURN f;
    END IF;
    IF target.assignee_type = 'member' AND target.assignee_id IS NOT NULL THEN
        f.handler_type := 'member';
        f.handler_id := target.assignee_id;
    ELSIF target.assignee_type = 'agent' AND target.assignee_id IS NOT NULL THEN
        -- An agent running the linked task is not a person: keep the current
        -- person as the handler. If none was set, the feedback stays unassigned.
        IF current_type = 'member' AND current_id IS NOT NULL THEN
            f.handler_type := 'member';
            f.handler_id := current_id;
        END IF;
    END IF;
    IF NOT follow_status OR f.status IN ('pending', 'declined')
       OR (f.status = 'closed' AND NOT reopened) THEN
        RETURN f;
    END IF;

    SELECT category INTO lifecycle FROM issue_status
    WHERE workspace_id = f.workspace_id AND key = target.status;
    -- Older workspaces might not have seeded their built-in catalog yet.
    lifecycle := COALESCE(lifecycle, CASE
        WHEN target.status = 'done' THEN 'done'
        WHEN target.status = 'cancelled' THEN 'closed'
        WHEN target.status IN ('in_progress', 'in_review', 'blocked') THEN 'started'
        ELSE 'unstarted' END);
    f.status := CASE
        WHEN lifecycle = 'done' THEN 'awaiting_verification'
        WHEN lifecycle = 'closed' THEN 'accepted'
        WHEN lifecycle = 'started' OR reopened THEN 'in_progress'
        WHEN f.status = 'awaiting_verification' THEN 'accepted'
        ELSE f.status END;
    RETURN f;
END
$$;

-- Repair existing handler rows that point at an agent: restore the latest
-- human handler recorded in the feedback history if that member is still in
-- the workspace; otherwise leave the feedback unassigned.
DO $$
DECLARE
    original experience_feedback;
    prior_id uuid;
BEGIN
    FOR original IN
        SELECT * FROM experience_feedback
        WHERE handler_type = 'agent'
        ORDER BY id FOR NO KEY UPDATE
    LOOP
        prior_id := NULL;
        SELECT (e.payload->>'handler_id')::uuid INTO prior_id
        FROM experience_feedback_event e
        JOIN member m ON m.workspace_id = e.workspace_id
            AND m.user_id = (e.payload->>'handler_id')::uuid
        WHERE e.workspace_id = original.workspace_id
          AND e.feedback_id = original.id
          AND e.payload->>'handler_type' = 'member'
          AND e.payload ? 'handler_id'
          AND e.payload->>'action' IN ('set_handler', 'accept')
        ORDER BY e.created_at DESC, e.id DESC
        LIMIT 1;

        UPDATE experience_feedback
        SET handler_type = CASE WHEN prior_id IS NULL THEN NULL ELSE 'member' END,
            handler_id = prior_id,
            updated_at = now()
        WHERE workspace_id = original.workspace_id AND id = original.id;

        INSERT INTO experience_feedback_event
            (workspace_id, feedback_id, kind, actor_type, actor_id, payload)
        VALUES (original.workspace_id, original.id, 'system', 'system',
                '00000000-0000-0000-0000-000000000000',
                '{"action":"sync_issue"}');
    END LOOP;
END $$;
