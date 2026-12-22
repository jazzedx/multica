-- Moving a machine to the workspace service account makes its runtimes
-- public. Keep the access policy they had before, so switching the machine
-- back to personal can restore it. NULL means nothing was recorded.
ALTER TABLE agent_runtime
    ADD COLUMN IF NOT EXISTS prior_visibility TEXT,
    ADD COLUMN IF NOT EXISTS prior_shared_with UUID[];
