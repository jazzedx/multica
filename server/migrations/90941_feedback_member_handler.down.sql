-- Restore the previous sync function (agent handlers allowed again). The
-- repaired handler rows are kept: a person is a valid handler either way.
CREATE OR REPLACE FUNCTION feedback_apply_primary(f experience_feedback, follow_status boolean, reopened boolean)
RETURNS experience_feedback LANGUAGE plpgsql AS $$
DECLARE
    target record;
    lifecycle text;
BEGIN
    f.handler_type := NULL;
    f.handler_id := NULL;
    IF f.linked_issue_id IS NULL THEN
        IF f.status IN ('in_progress', 'awaiting_verification') THEN
            f.status := 'accepted';
        END IF;
        RETURN f;
    END IF;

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
    IF target.assignee_type IN ('member', 'agent') AND target.assignee_id IS NOT NULL THEN
        f.handler_type := target.assignee_type;
        f.handler_id := target.assignee_id;
    END IF;
    IF NOT follow_status OR f.status IN ('pending', 'declined')
       OR (f.status = 'closed' AND NOT reopened) THEN
        RETURN f;
    END IF;

    SELECT category INTO lifecycle FROM issue_status
    WHERE workspace_id = f.workspace_id AND key = target.status;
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
