-- Feedback linked before 90887 did not follow the primary issue's assignee.
-- The hub move in 90891 also left source-workspace issues in the editable
-- roster, where they could neither be resolved nor replaced by a handover.
DO $$
DECLARE
    original experience_feedback;
    desired experience_feedback;
    local_ids uuid[];
    source_ids uuid[];
    audit jsonb;
BEGIN
    FOR original IN
        SELECT * FROM experience_feedback
        WHERE linked_issue_id IS NOT NULL OR cardinality(additional_issue_ids) > 0
        ORDER BY id FOR NO KEY UPDATE
    LOOP
        desired := original;
        audit := NULL;

        IF original.source_workspace_id <> original.workspace_id THEN
            -- Preserve order when a local secondary must become the primary.
            -- Only existing issues in the recorded source may enter history.
            SELECT COALESCE(array_agg(i.id ORDER BY l.pos)
                        FILTER (WHERE i.workspace_id = original.workspace_id), '{}'),
                   COALESCE(array_agg(i.id ORDER BY l.pos)
                        FILTER (WHERE i.workspace_id = original.source_workspace_id), '{}')
            INTO local_ids, source_ids
            FROM unnest(array_prepend(original.linked_issue_id, original.additional_issue_ids))
                WITH ORDINALITY l(id, pos)
            JOIN issue i ON i.id = l.id;

            IF (original.linked_issue_id, original.additional_issue_ids)
                IS DISTINCT FROM (local_ids[1], local_ids[2:]) THEN
                UPDATE experience_feedback
                SET linked_issue_id = local_ids[1], additional_issue_ids = local_ids[2:], updated_at = now()
                WHERE id = original.id AND workspace_id = original.workspace_id
                RETURNING * INTO desired;

                -- Changing the primary fires the normal workflow trigger.
                -- This repair must not reopen, close or advance any feedback.
                IF desired.status <> original.status THEN
                    UPDATE experience_feedback SET status = original.status
                    WHERE id = original.id AND workspace_id = original.workspace_id;
                END IF;
                audit := jsonb_build_object('action', 'archive_source_issues', 'source_issue_ids', source_ids);
            END IF;
        END IF;

        IF desired.linked_issue_id IS NOT NULL THEN
            -- Use the same workspace and visibility checks as live changes.
            -- An agent assignee is the agent itself, never a machine owner.
            desired := feedback_apply_primary(desired, false, false);
            IF (original.handler_type, original.handler_id)
                IS DISTINCT FROM (desired.handler_type, desired.handler_id) THEN
                UPDATE experience_feedback
                SET handler_type = desired.handler_type, handler_id = desired.handler_id, updated_at = now()
                WHERE id = original.id AND workspace_id = original.workspace_id;
                audit := COALESCE(audit, '{"action":"sync_issue"}'::jsonb);
            END IF;
        END IF;

        IF audit IS NOT NULL THEN
            INSERT INTO experience_feedback_event (workspace_id, feedback_id, kind, actor_type, actor_id, payload)
            VALUES (original.workspace_id, original.id, 'system', 'system',
                    '00000000-0000-0000-0000-000000000000', audit);
        END IF;
    END LOOP;
END $$;
