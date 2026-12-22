-- The original type and number remain the permanent address of a feedback item.
ALTER TABLE experience_feedback
    ADD COLUMN IF NOT EXISTS type_override TEXT
        CHECK (type_override IN ('problem', 'optimization', 'requirement'));
