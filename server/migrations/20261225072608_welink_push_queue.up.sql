-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink push queue and per-recipient delivery log (VTX-409 A-2).

-- One row per recipient per event occurrence. The sender consumes pending rows
-- independently so one recipient's failure never blocks another's. The
-- upstream is the mock in A-2; no real WeLink credential is used.
CREATE TABLE IF NOT EXISTS welink_push_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    event TEXT NOT NULL CHECK (event IN ('ops_alert', 'blocked_task')),
    event_ref TEXT NOT NULL,
    policy_id UUID,
    recipient_kind TEXT NOT NULL DEFAULT 'dm' CHECK (recipient_kind IN ('dm', 'group')),
    recipient_id TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'expired')),
    attempts INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only record of what happened to a queue row: a delivery, a scheduled
-- backoff, an expiry or a permanent failure. The settings page reads it
-- newest-first.
CREATE TABLE IF NOT EXISTS welink_delivery_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    queue_id UUID NOT NULL,
    workspace_id UUID NOT NULL,
    event TEXT NOT NULL,
    recipient_id TEXT NOT NULL,
    recipient_name TEXT,
    recipient_kind TEXT NOT NULL DEFAULT 'dm',
    status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'retrying', 'expired')),
    code TEXT,
    err_msg TEXT,
    attempts INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
