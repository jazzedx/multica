-- Assigning the linked task to a squad cleared the person handling the
-- feedback, because 90941 kept that person for agent assignees only. Same body
-- as 90941 with squads treated the same way. Handlers cleared before this
-- migration are not restored: the history does not record all of them.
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
    ELSIF target.assignee_type IN ('agent', 'squad') AND target.assignee_id IS NOT NULL THEN
        -- An agent or a squad is not a person: keep the current person as the
        -- handler. If none was set, the feedback stays unassigned.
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
