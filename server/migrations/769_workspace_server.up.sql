CREATE TABLE workspace_server (
    workspace_id uuid NOT NULL,
    id uuid NOT NULL,
    target jsonb NOT NULL,
    credential bytea NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    sample jsonb,
    next_sample_at timestamptz NOT NULL DEFAULT now()
);
