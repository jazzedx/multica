-- Undo the hub migration: move feedback back to the workspace it came from,
-- renumber it on that workspace's sequence, and drop the source column.

DO $$
DECLARE
    row_rec RECORD;
    next_number INTEGER;
BEGIN
    FOR row_rec IN
        SELECT id, workspace_id, source_workspace_id, type_key
        FROM experience_feedback
        WHERE source_workspace_id IS NOT NULL
          AND source_workspace_id <> workspace_id
        ORDER BY created_at ASC, id ASC
    LOOP
        INSERT INTO experience_feedback_counter (workspace_id, type_key, counter)
        VALUES (row_rec.source_workspace_id, row_rec.type_key, 1)
        ON CONFLICT (workspace_id, type_key)
        DO UPDATE SET counter = experience_feedback_counter.counter + 1
        RETURNING counter INTO next_number;

        UPDATE experience_feedback
        SET workspace_id = row_rec.source_workspace_id,
            number = next_number
        WHERE id = row_rec.id;

        UPDATE experience_feedback_event
        SET workspace_id = row_rec.source_workspace_id
        WHERE feedback_id = row_rec.id;

        UPDATE experience_feedback_comment
        SET workspace_id = row_rec.source_workspace_id
        WHERE feedback_id = row_rec.id;
    END LOOP;
END $$;

ALTER TABLE experience_feedback DROP COLUMN IF EXISTS source_workspace_id;
