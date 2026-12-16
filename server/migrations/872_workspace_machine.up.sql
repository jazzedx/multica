-- Workspace-level settings for one machine, keyed by the daemon that hosts the
-- machine's runtimes. Rows outlive runtime GC so a machine keeps its kind and
-- labels when it re-registers.
CREATE TABLE workspace_machine (
    workspace_id uuid NOT NULL,
    daemon_id text NOT NULL CHECK (char_length(daemon_id) BETWEEN 1 AND 255),
    kind text CHECK (kind IN ('personal', 'self_hosted')),
    labels text[] NOT NULL DEFAULT '{}',
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now()
);
