ALTER TABLE agent_runtime
    DROP COLUMN IF EXISTS prior_shared_with,
    DROP COLUMN IF EXISTS prior_visibility;
