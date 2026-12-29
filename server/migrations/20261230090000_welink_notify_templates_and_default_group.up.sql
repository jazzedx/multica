-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink notification feedback (VTX-524): editable notification templates and
-- a per-workspace default recipient group for the recipients already saved on
-- existing policies.

CREATE TABLE IF NOT EXISTS welink_notify_template (
    workspace_id UUID NOT NULL,
    event TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT true,
    title TEXT NOT NULL DEFAULT '',
    body JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, event)
);

-- Consolidate the recipients saved on existing policies into one recipient
-- group named "<workspace>默认" per workspace: policies point at that group
-- (no individual recipients on the policy any more), the old per-person
-- groups are removed, and the member list moves with them.
DO $$
DECLARE
    ws RECORD;
    default_name TEXT;
    gid UUID;
    members JSONB;
BEGIN
    FOR ws IN
        SELECT w.id AS workspace_id, w.name AS workspace_name
        FROM workspace w
        WHERE EXISTS (
            SELECT 1 FROM welink_notify_policy p
            WHERE p.workspace_id = w.id
              AND (jsonb_array_length(COALESCE(p.recipient_group_ids, '[]'::jsonb)) > 0
                   OR jsonb_array_length(COALESCE(p.recipient_ids, '[]'::jsonb)) > 0)
        )
    LOOP
        default_name := ws.workspace_name || '默认';

        SELECT COALESCE(jsonb_agg(DISTINCT member ORDER BY member), '[]'::jsonb) INTO members
        FROM (
            SELECT r.value AS member
            FROM welink_notify_policy p,
                 LATERAL jsonb_array_elements_text(COALESCE(p.recipient_ids, '[]'::jsonb)) AS r(value)
            WHERE p.workspace_id = ws.workspace_id
            UNION
            SELECT m.value AS member
            FROM welink_notify_policy p
            JOIN LATERAL jsonb_array_elements_text(COALESCE(p.recipient_group_ids, '[]'::jsonb)) AS g(value) ON true
            JOIN welink_notify_group gr
              ON gr.workspace_id = p.workspace_id AND gr.group_id::text = g.value
            JOIN LATERAL jsonb_array_elements_text(COALESCE(gr.member_ids, '[]'::jsonb)) AS m(value) ON true
            WHERE p.workspace_id = ws.workspace_id
        ) recipient_list
        WHERE member <> '';

        IF members = '[]'::jsonb THEN
            CONTINUE;
        END IF;

        SELECT group_id INTO gid
        FROM welink_notify_group
        WHERE workspace_id = ws.workspace_id AND name = default_name
        LIMIT 1;

        IF gid IS NULL THEN
            INSERT INTO welink_notify_group (workspace_id, name, member_ids)
            VALUES (ws.workspace_id, default_name, members)
            RETURNING group_id INTO gid;
        ELSE
            -- Keep any members already in the default group and add the
            -- migrated recipients; each member belongs to one group.
            SELECT COALESCE(jsonb_agg(DISTINCT member ORDER BY member), '[]'::jsonb) INTO members
            FROM (
                SELECT x AS member FROM jsonb_array_elements_text(members) AS x
                UNION
                SELECT y AS member
                FROM welink_notify_group cur, jsonb_array_elements_text(COALESCE(cur.member_ids, '[]'::jsonb)) AS y
                WHERE cur.workspace_id = ws.workspace_id AND cur.group_id = gid
            ) merged;
            UPDATE welink_notify_group
            SET member_ids = members, updated_at = now()
            WHERE workspace_id = ws.workspace_id AND group_id = gid;
        END IF;

        -- Remove the migrated members from every other group of the workspace
        -- (one group per member).
        UPDATE welink_notify_group g
        SET member_ids = COALESCE((
                SELECT jsonb_agg(x ORDER BY x)
                FROM jsonb_array_elements_text(COALESCE(g.member_ids, '[]'::jsonb)) AS x
                WHERE NOT (members ? x)
            ), '[]'::jsonb),
            updated_at = now()
        WHERE g.workspace_id = ws.workspace_id
          AND g.group_id <> gid;

        -- Policies that had individual recipients now deliver to the default
        -- group only; recipient_ids is the legacy mirror and is cleared.
        UPDATE welink_notify_policy
        SET recipient_group_ids = jsonb_build_array(gid::text),
            recipient_ids = '[]'::jsonb,
            updated_at = now()
        WHERE workspace_id = ws.workspace_id
          AND (jsonb_array_length(COALESCE(recipient_group_ids, '[]'::jsonb)) > 0
               OR jsonb_array_length(COALESCE(recipient_ids, '[]'::jsonb)) > 0);

        -- The old per-person groups are now empty (or duplicate the default
        -- group) and unreferenced: drop them.
        DELETE FROM welink_notify_group g
        WHERE g.workspace_id = ws.workspace_id
          AND g.group_id <> gid
          AND (jsonb_array_length(COALESCE(g.member_ids, '[]'::jsonb)) = 0
               OR COALESCE(g.member_ids, '[]'::jsonb) <@ members)
          AND NOT EXISTS (
              SELECT 1 FROM welink_notify_policy p
              WHERE p.workspace_id = g.workspace_id
                AND p.recipient_group_ids ? g.group_id::text
          );
    END LOOP;
END $$;
