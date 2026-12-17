-- Issue changes can originate from the web, CLI, workflows or bulk operations.
-- Keep the derived fields and history in the transaction that owns the issue.
ALTER TABLE experience_feedback_event
    DROP CONSTRAINT IF EXISTS experience_feedback_event_actor_type_check,
    ADD CONSTRAINT experience_feedback_event_actor_type_check
        CHECK (actor_type IN ('member', 'agent', 'system'));

CREATE FUNCTION feedback_apply_primary(f experience_feedback, follow_status boolean, reopened boolean)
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

CREATE FUNCTION feedback_on_primary_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RETURN feedback_apply_primary(NEW, true, false);
END
$$;

CREATE TRIGGER feedback_on_primary_link
BEFORE UPDATE OF linked_issue_id, status ON experience_feedback
FOR EACH ROW WHEN (OLD.linked_issue_id IS DISTINCT FROM NEW.linked_issue_id
    OR (NEW.linked_issue_id IS NOT NULL AND OLD.status = 'pending' AND NEW.status = 'accepted'))
EXECUTE FUNCTION feedback_on_primary_link();

CREATE FUNCTION feedback_on_issue_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    before_row experience_feedback;
    after_row experience_feedback;
    follow_status boolean;
    reopened boolean;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        follow_status := OLD.status IS DISTINCT FROM NEW.status OR OLD.project_id IS DISTINCT FROM NEW.project_id;
        IF NOT follow_status AND (OLD.assignee_type, OLD.assignee_id) IS NOT DISTINCT FROM
                                 (NEW.assignee_type, NEW.assignee_id) THEN
            RETURN NULL;
        END IF;
    END IF;

    -- Lock in a stable order, including secondary links. If the primary is
    -- being deleted concurrently, recheck which issue owns the feedback.
    FOR before_row IN
        SELECT * FROM experience_feedback
        WHERE workspace_id = OLD.workspace_id
          AND (linked_issue_id = OLD.id OR OLD.id = ANY(additional_issue_ids))
        ORDER BY id FOR NO KEY UPDATE
    LOOP
        IF TG_OP = 'DELETE' THEN
            IF before_row.linked_issue_id IS DISTINCT FROM OLD.id THEN
                UPDATE experience_feedback SET additional_issue_ids = array_remove(additional_issue_ids, OLD.id),
                    updated_at = now()
                WHERE workspace_id = OLD.workspace_id AND id = before_row.id;
                CONTINUE;
            END IF;
            UPDATE experience_feedback SET linked_issue_id = additional_issue_ids[1],
                additional_issue_ids = additional_issue_ids[2:], updated_at = now()
            WHERE workspace_id = OLD.workspace_id AND id = before_row.id
            RETURNING * INTO after_row;
        ELSE
            IF before_row.linked_issue_id IS DISTINCT FROM OLD.id THEN
                CONTINUE;
            END IF;
            reopened := OLD.status IS DISTINCT FROM NEW.status
                AND issue_effective_status(OLD.workspace_id, OLD.status) IN ('done', 'cancelled')
                AND issue_effective_status(NEW.workspace_id, NEW.status) NOT IN ('done', 'cancelled');
            after_row := feedback_apply_primary(before_row, follow_status, reopened);
            IF (before_row.status, before_row.handler_type, before_row.handler_id) IS NOT DISTINCT FROM
               (after_row.status, after_row.handler_type, after_row.handler_id) THEN
                CONTINUE;
            END IF;
            UPDATE experience_feedback SET status = after_row.status,
                handler_type = after_row.handler_type, handler_id = after_row.handler_id, updated_at = now()
            WHERE workspace_id = OLD.workspace_id AND id = before_row.id;
        END IF;
        INSERT INTO experience_feedback_event
            (workspace_id, feedback_id, kind, actor_type, actor_id, from_status, to_status, payload)
        VALUES (before_row.workspace_id, before_row.id, 'system', 'system',
            '00000000-0000-0000-0000-000000000000',
            CASE WHEN before_row.status <> after_row.status THEN before_row.status END,
            CASE WHEN before_row.status <> after_row.status THEN after_row.status END,
            '{"action":"sync_issue"}');
    END LOOP;
    RETURN NULL;
END
$$;

CREATE TRIGGER feedback_on_issue_change
AFTER UPDATE OF status, assignee_type, assignee_id, project_id OR DELETE ON issue
FOR EACH ROW EXECUTE FUNCTION feedback_on_issue_change();
