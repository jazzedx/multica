-- A linked-task sync can change both the workflow status and the handler.
-- Record the handler before/after and the issue that caused the sync in the
-- event payload so the feedback timeline can show the full change.
CREATE OR REPLACE FUNCTION feedback_on_issue_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    before_row experience_feedback;
    after_row experience_feedback;
    follow_status boolean;
    reopened boolean;
    event_payload jsonb;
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
          AND (linked_issue_id = OLD.id OR additional_issue_ids @> ARRAY[OLD.id])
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
        event_payload := jsonb_build_object('action', 'sync_issue', 'issue_id', OLD.id::text);
        IF (before_row.handler_type, before_row.handler_id) IS DISTINCT FROM
           (after_row.handler_type, after_row.handler_id) THEN
            event_payload := event_payload || jsonb_build_object(
                'from_handler_type', COALESCE(before_row.handler_type, ''),
                'from_handler_id', COALESCE(before_row.handler_id::text, ''),
                'handler_type', COALESCE(after_row.handler_type, ''),
                'handler_id', COALESCE(after_row.handler_id::text, '')
            );
        END IF;
        INSERT INTO experience_feedback_event
            (workspace_id, feedback_id, kind, actor_type, actor_id, from_status, to_status, payload)
        VALUES (before_row.workspace_id, before_row.id, 'system', 'system',
            '00000000-0000-0000-0000-000000000000',
            CASE WHEN before_row.status <> after_row.status THEN before_row.status END,
            CASE WHEN before_row.status <> after_row.status THEN after_row.status END,
            event_payload);
    END LOOP;
    RETURN NULL;
END
$$;
