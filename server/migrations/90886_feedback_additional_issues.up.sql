ALTER TABLE experience_feedback
    ADD COLUMN IF NOT EXISTS additional_issue_ids uuid[] NOT NULL DEFAULT '{}';
