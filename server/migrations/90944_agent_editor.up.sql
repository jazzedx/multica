-- Bind a grant to the current membership and owner, never just a reusable user ID.
CREATE TABLE agent_editor (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    member_id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, agent_id, user_id)
);

-- Only the editable fields are saved. Never copy the runtime or account config.
CREATE TABLE agent_editor_revision (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    actor_id uuid NOT NULL,
    fields text[] NOT NULL,
    previous jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id, agent_id, owner_id, created_at, id)
);
