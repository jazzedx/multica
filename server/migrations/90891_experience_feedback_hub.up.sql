-- Experience feedback hub: feedback is stored in the hub workspace
-- (Vertex-AI) no matter which workspace it was submitted from, and records
-- the workspace it came from in source_workspace_id.

ALTER TABLE experience_feedback ADD COLUMN source_workspace_id UUID;

-- Existing rows were submitted and stored in the same workspace.
UPDATE experience_feedback
SET source_workspace_id = workspace_id
WHERE source_workspace_id IS NULL;

-- Move feedback stored in other workspaces into the hub and renumber it on the
-- hub's per-type sequence so the unique (workspace_id, type_key, number) key
-- holds. Events and comments follow the feedback row; attachments stay in the
-- uploader's workspace and are looked up by feedback_id.
DO $$
DECLARE
    hub_id UUID;
    row_rec RECORD;
    next_number INTEGER;
BEGIN
    SELECT id INTO hub_id FROM workspace WHERE slug = 'vertex-ai' LIMIT 1;
    IF hub_id IS NULL THEN
        RETURN;
    END IF;

    FOR row_rec IN
        SELECT id, workspace_id, type_key
        FROM experience_feedback
        WHERE workspace_id <> hub_id
          -- A removed workspace can leave legacy rows behind. Keep them out
          -- of the hub and do not allocate public numbers for them.
          AND EXISTS (SELECT 1 FROM workspace w WHERE w.id = experience_feedback.workspace_id)
        ORDER BY created_at ASC, id ASC
    LOOP
        INSERT INTO experience_feedback_counter (workspace_id, type_key, counter)
        VALUES (hub_id, row_rec.type_key, 1)
        ON CONFLICT (workspace_id, type_key)
        DO UPDATE SET counter = experience_feedback_counter.counter + 1
        RETURNING counter INTO next_number;

        UPDATE experience_feedback
        SET workspace_id = hub_id,
            number = next_number,
            source_workspace_id = row_rec.workspace_id
        WHERE id = row_rec.id;

        UPDATE experience_feedback_event
        SET workspace_id = hub_id
        WHERE feedback_id = row_rec.id;

        UPDATE experience_feedback_comment
        SET workspace_id = hub_id
        WHERE feedback_id = row_rec.id;
    END LOOP;
END $$;
