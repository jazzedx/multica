-- Self-hosted cloud machines are workspace assets. Keep the credential owner
-- separately so an existing daemon can reconnect while the runtime's logical
-- owner moves to the workspace service account.
ALTER TABLE agent_runtime
    ADD COLUMN IF NOT EXISTS transport_owner_id UUID;

DO $$
DECLARE
    machine RECORD;
    service_user_id UUID;
    service_email TEXT;
BEGIN
    FOR machine IN
        SELECT DISTINCT wm.workspace_id, w.name AS workspace_name
        FROM workspace_machine wm
        JOIN workspace w ON w.id = wm.workspace_id
        WHERE wm.kind = 'self_hosted'
    LOOP
        SELECT sa.user_id
          INTO service_user_id
          FROM workspace_service_account sa
         WHERE sa.workspace_id = machine.workspace_id;

        IF service_user_id IS NULL THEN
            service_user_id := gen_random_uuid();
            service_email := 'svc-' || machine.workspace_id::text || '@service.multica.invalid';

            INSERT INTO "user" (id, name, email, kind, onboarded_at)
            VALUES (
                service_user_id,
                'Self-hosted cloud · ' || machine.workspace_name,
                service_email,
                'service',
                now()
            );

            INSERT INTO workspace_service_account (workspace_id, user_id)
            VALUES (machine.workspace_id, service_user_id)
            ON CONFLICT (workspace_id) DO UPDATE
                SET user_id = EXCLUDED.user_id;

            INSERT INTO member (workspace_id, user_id, role)
            VALUES (machine.workspace_id, service_user_id, 'member')
            ON CONFLICT (workspace_id, user_id) DO NOTHING;
        END IF;

        UPDATE agent_runtime r
           SET transport_owner_id = COALESCE(r.transport_owner_id, r.owner_id),
               owner_id = service_user_id,
               visibility = 'public',
               shared_with = '{}',
               updated_at = now()
         WHERE r.workspace_id = machine.workspace_id
           AND r.runtime_mode = 'local'
           AND r.daemon_id IN (
               SELECT wm.daemon_id
               FROM workspace_machine wm
               WHERE wm.workspace_id = machine.workspace_id
                 AND wm.kind = 'self_hosted'
           )
           AND r.owner_id IS DISTINCT FROM service_user_id;
    END LOOP;
END $$;

