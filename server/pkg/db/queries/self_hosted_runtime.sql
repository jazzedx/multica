-- Ownership moves for self-hosted cloud machines: a machine an administrator
-- marks self-hosted moves to the workspace service account, and goes back to
-- the member whose credential runs it when that account is turned off.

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

-- name: ReturnServiceAccountRuntimesToTransportOwners :many
-- Turning the service account off: runtimes that run on a member's own
-- credential go back to that member, with the access policy they had before
-- the move, instead of being taken down with the account. Runtimes whose
-- credential owner has left the workspace stay with the account and are
-- taken down. The predicate matches GetServiceAccountImpact.
UPDATE agent_runtime r
SET owner_id = r.transport_owner_id,
    transport_owner_id = NULL,
    visibility = COALESCE(r.prior_visibility, r.visibility),
    shared_with = CASE WHEN r.prior_shared_with IS NULL THEN r.shared_with
        ELSE ARRAY(
            SELECT u FROM unnest(r.prior_shared_with) AS u
            WHERE EXISTS (SELECT 1 FROM member m WHERE m.workspace_id = r.workspace_id AND m.user_id = u)
        ) END,
    prior_visibility = NULL,
    prior_shared_with = NULL,
    updated_at = now()
WHERE r.workspace_id = @workspace_id
  AND r.owner_id = @service_account_id
  AND r.transport_owner_id IS NOT NULL
  AND EXISTS (
      SELECT 1 FROM member m
      WHERE m.workspace_id = r.workspace_id AND m.user_id = r.transport_owner_id
  )
RETURNING r.id;

-- name: ReclaimRetiredServiceAccountRuntimesForCredentialOwner :many
-- Rows left behind by a service account that was turned off before its
-- member-run runtimes were handed back: the member whose credential runs the
-- machine takes them over when it reconnects without a current account.
UPDATE agent_runtime r
SET owner_id = @owner_id,
    transport_owner_id = NULL,
    visibility = COALESCE(r.prior_visibility, r.visibility),
    shared_with = CASE WHEN r.prior_shared_with IS NULL THEN r.shared_with
        ELSE ARRAY(
            SELECT u FROM unnest(r.prior_shared_with) AS u
            WHERE EXISTS (SELECT 1 FROM member m WHERE m.workspace_id = r.workspace_id AND m.user_id = u)
        ) END,
    prior_visibility = NULL,
    prior_shared_with = NULL,
    updated_at = now()
WHERE r.workspace_id = @workspace_id
  AND r.daemon_id = @daemon_id
  AND r.transport_owner_id = @owner_id
  AND r.owner_id IN (
      SELECT su.id FROM "user" su
      WHERE su.kind = 'service' AND su.deleted_at IS NOT NULL
  )
RETURNING r.id;
