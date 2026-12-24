-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink notification settings (VTX-329 A-1).

-- Global administrators: people the owner of the company admin workspace
-- appointed to configure the instance-wide WeLink notification policies.
CREATE TABLE IF NOT EXISTS global_admin (
    user_id UUID PRIMARY KEY,
    appointed_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The WeLink app installation. A single instance-wide app; A-1 creates the
-- table and its credential columns only and writes no real credentials.
CREATE TABLE IF NOT EXISTS welink_installation (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    app_id TEXT,
    app_secret_encrypted BYTEA,
    status TEXT NOT NULL DEFAULT 'not_connected' CHECK (status IN ('not_connected', 'active')),
    installed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Member <-> WeLink user id binding. A-1 only reads it for the recipient
-- chips (bound / unbound / delivery failed); the binding flow comes later.
CREATE TABLE IF NOT EXISTS welink_user_binding (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL UNIQUE,
    welink_user_id TEXT,
    source TEXT NOT NULL DEFAULT 'oauth' CHECK (source IN ('oauth', 'employee_no')),
    status TEXT NOT NULL DEFAULT 'unbound' CHECK (status IN ('bound', 'unbound', 'needs_follow')),
    bound_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Per-workspace notification policy: one row per event.
--   ops_alert    - operations board alerts, filtered by min_level
--   blocked_task - tasks that got blocked
-- recipient_ids holds the members chosen as recipients (user ids).
CREATE TABLE IF NOT EXISTS welink_notify_policy (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    event TEXT NOT NULL CHECK (event IN ('ops_alert', 'blocked_task')),
    min_level TEXT CHECK (min_level IS NULL OR min_level IN ('critical', 'warning', 'info')),
    recipient_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    channel TEXT NOT NULL DEFAULT 'notification_center' CHECK (channel IN ('notification_center')),
    updated_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, event)
);
