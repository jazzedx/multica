DROP TRIGGER IF EXISTS feedback_on_issue_change ON issue;
DROP TRIGGER IF EXISTS feedback_on_primary_link ON experience_feedback;
DROP FUNCTION IF EXISTS feedback_on_issue_change();
DROP FUNCTION IF EXISTS feedback_on_primary_link();
DROP FUNCTION IF EXISTS feedback_apply_primary(experience_feedback, boolean, boolean);
-- Preserve the historical system events while restricting new writes.
ALTER TABLE experience_feedback_event
    DROP CONSTRAINT IF EXISTS experience_feedback_event_actor_type_check,
    ADD CONSTRAINT experience_feedback_event_actor_type_check
        CHECK (actor_type IN ('member', 'agent')) NOT VALID;
