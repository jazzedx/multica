-- Only opaque handles and scoped evidence live here. The task and wakeup
-- tables remain authoritative for execution, permissions and event consumption.
CREATE TABLE run_dispatch_receipt (
    workspace_id uuid NOT NULL,
    request_id text NOT NULL,
    issue_id uuid NOT NULL,
    source_run_id uuid,
    target_agent_id uuid NOT NULL,
    purpose text NOT NULL,
    generation bigint NOT NULL,
    step_key text NOT NULL,
    intent_key text NOT NULL,
    request_digest text NOT NULL,
    actual_run_id uuid,
    event_id uuid,
    requested_run_id uuid,
    config_ref text,
    blocked_reason text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, request_id),
    UNIQUE (workspace_id, issue_id, intent_key)
);
