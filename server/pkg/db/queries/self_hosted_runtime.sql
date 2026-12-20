-- Ownership moves for self-hosted cloud machines: a machine an administrator
-- marks self-hosted moves to the workspace service account.

-- name: AdoptSelfHostedMachineRuntimesByAdmin :many
-- An administrator marked the machine self-hosted: every local runtime a
-- person still owns moves to the service account at once, keeping that person
-- as the credential owner (their daemon keeps running) and the access policy
-- the runtime had, so switching back to personal can restore it.
UPDATE agent_runtime r
SET transport_owner_id = r.owner_id,
    owner_id = @service_account_id,
    prior_visibility = COALESCE(r.prior_visibility, r.visibility),
    prior_shared_with = COALESCE(r.prior_shared_with, r.shared_with),
    visibility = 'public',
    shared_with = '{}',
    updated_at = now()
FROM "user" u
WHERE u.id = r.owner_id
  AND u.kind = 'human'
  AND r.workspace_id = @workspace_id
  AND r.daemon_id = @daemon_id
  AND r.runtime_mode = 'local'
  AND EXISTS (
      SELECT 1 FROM workspace_machine wm
      WHERE wm.workspace_id = r.workspace_id
        AND wm.daemon_id = r.daemon_id
        AND wm.kind = 'self_hosted'
  )
RETURNING r.id;

-- name: CountSharedDefinitionAgentsOnMachine :one
-- Active agents on the machine that run a shared squad definition. Those
-- only run on their owner's own computer, so they stop claiming tasks once
-- the machine belongs to the workspace.
SELECT count(*)::bigint FROM agent a
JOIN agent_runtime r ON r.id = a.runtime_id
WHERE r.workspace_id = @workspace_id
  AND r.daemon_id = @daemon_id
  AND a.workspace_id = @workspace_id
  AND a.archived_at IS NULL
  AND (a.definition_source_id IS NOT NULL OR a.share_definition);
