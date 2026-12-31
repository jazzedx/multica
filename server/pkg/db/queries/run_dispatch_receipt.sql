-- name: GetDispatchReceipt :one
SELECT * FROM run_dispatch_receipt WHERE workspace_id = $1 AND request_id = $2;

-- name: BindDispatchReceipt :execrows
INSERT INTO run_dispatch_receipt (
    workspace_id, request_id, issue_id, source_run_id, target_agent_id, purpose,
    generation, step_key, intent_key, request_digest, actual_run_id, event_id, config_ref
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
ON CONFLICT DO NOTHING;

-- name: DispatchConfigRef :one
-- Hash within Postgres. No account secrets, repository URLs or grant lists
-- leave the database as part of a guard. The source and destination both use
-- current task ownership, never a token supplied in the request.
SELECT encode(sha256(convert_to(jsonb_build_array(
    w.id,i.id,i.project_id,w.repos,p.visibility,p.workflow_id,p.resources_updated_at,
    i.assignee_type,i.assignee_id,i.stage,
    a.id,a.owner_id,a.runtime_id,a.model,a.runtime_config,a.permission_mode,
    a.definition_source_id,a.archived_at,a.custom_env_sealed,a.custom_args_sealed,
    a.custom_env,a.custom_args,a.mcp_config_sealed,a.mcp_config,
    r.id,r.owner_id,r.provider,r.profile_id,r.visibility,r.shared_with,
    (SELECT jsonb_agg(jsonb_build_array(it.target_type,it.target_id) ORDER BY it.id)
      FROM agent_invocation_target it WHERE it.agent_id = a.id),
    (SELECT pm.user_id FROM project_member pm WHERE pm.workspace_id = w.id
      AND pm.project_id = i.project_id AND pm.user_id = COALESCE(t.originator_user_id,t.initiator_user_id,CASE WHEN a.permission_mode='private' AND NOT a.share_definition AND a.definition_source_id IS NULL THEN a.owner_id END) LIMIT 1),
    (SELECT wm.role FROM member wm WHERE wm.workspace_id = w.id
      AND wm.user_id = COALESCE(t.originator_user_id,t.initiator_user_id,CASE WHEN a.permission_mode='private' AND NOT a.share_definition AND a.definition_source_id IS NULL THEN a.owner_id END) LIMIT 1)
)::text,'UTF8')), 'hex')::text AS config_ref
FROM agent_task_queue t JOIN agent a ON t.agent_id=a.id
JOIN issue i ON t.issue_id=i.id AND i.workspace_id=a.workspace_id
JOIN workspace w ON w.id=a.workspace_id
JOIN agent_runtime r ON r.id=t.runtime_id AND r.workspace_id=w.id
LEFT JOIN project p ON p.id=i.project_id AND p.workspace_id=w.id
WHERE t.id=$1 AND t.runtime_id=a.runtime_id AND a.archived_at IS NULL;

-- name: DispatchQuotaBlocked :one
-- An explicit terminal refusal within an administrator-verified billing
-- scope wins until a later positive observation or successful scoped call.
WITH latest AS (
 SELECT t.completed_at,t.failure_reason FROM agent_task_queue t
 JOIN agent_runtime r ON r.id=t.runtime_id
 JOIN task_usage u ON u.task_id=t.id AND u.model = @model AND u.provider = @provider
 WHERE r.workspace_id = @workspace_id AND r.provider = @provider AND r.id=ANY(@runtimes::uuid[])
 AND t.completed_at>= @verified_at::timestamptz AND (t.status='completed' OR t.failure_reason = @reason::text)
 ORDER BY t.completed_at DESC LIMIT 1
)
SELECT EXISTS (
 SELECT 1 FROM latest l WHERE l.failure_reason = @reason::text AND NOT EXISTS(
  SELECT 1 FROM runtime_rate_limit rl JOIN agent_runtime rt ON rt.id=rl.runtime_id
  WHERE rt.workspace_id = @workspace_id AND rt.provider = @provider AND rl.workspace_id=rt.workspace_id
  AND rt.id=ANY(@runtimes::uuid[]) AND rl.observed_at>l.completed_at AND rl.snapshot->>'status'='allowed'
 )
) AS blocked;

-- name: ObserveRuntimeOrphans :exec
-- Record a generation-bound observation before settlement. A missing report
-- is never evidence of exit. Ignore stale observations from a previous claim.
WITH evidence AS (
 SELECT (item.value->>'task_id')::uuid AS task_id,
 (item.value->>'dispatched_at')::timestamptz AS dispatched_at,
 item.value->>'instance_ref' AS instance_ref,item.value->>'state' AS state,
 (item.value->>'observed_at')::timestamptz AS observed_at
 FROM jsonb_array_elements(sqlc.arg(observations)::jsonb) item
), candidates AS (
 SELECT t.id,t.dispatched_at,e.state,e.instance_ref,e.observed_at
 FROM agent_task_queue t
 LEFT JOIN evidence e ON e.task_id=t.id
 WHERE t.runtime_id=sqlc.arg(runtime_id) AND t.status='running'
 AND COALESCE(t.prepare_lease_expires_at <= now(),true)
 AND ((e.task_id IS NULL AND NOT sqlc.arg(recheck)::boolean
        AND t.outcome->'diagnostics'->>'step' IS DISTINCT FROM 'recovery')
   OR (e.task_id IS NOT NULL AND e.dispatched_at=t.dispatched_at
        AND t.started_at<=e.observed_at AND t.started_at>=t.dispatched_at
        AND COALESCE(t.outcome->>'recovery_instance',e.instance_ref)=e.instance_ref
        AND (t.outcome->>'recovery_observed_at' IS NULL
             OR (t.outcome->>'recovery_observed_at')::timestamptz<e.observed_at)))
 FOR UPDATE OF t
)
UPDATE agent_task_queue t SET
 outcome=COALESCE(t.outcome,'{}'::jsonb) || jsonb_build_object(
 'recovery_instance',c.instance_ref,'recovery_observed_at',c.observed_at,
 'diagnostics',jsonb_build_object('step','recovery','operation','observe_process',
 'process_state',COALESCE(c.state,'unknown'),'process_identity','unknown',
 'evidence_source',CASE WHEN c.instance_ref IS NULL THEN 'unreported' ELSE 'process_group' END,
 'observed_at',c.observed_at,'at',clock_timestamp()))
FROM candidates c WHERE t.id=c.id AND t.status='running' AND t.dispatched_at IS NOT DISTINCT FROM c.dispatched_at;

-- name: SettleObservedOrphans :many
-- Only pre-execution rows (after lease expiry) or verified exits may close.
-- An independent Muse worker retains the existing stronger cleanup fence.
UPDATE agent_task_queue t SET status='failed',completed_at=now(),
 error='daemon restarted while task was in flight',
 failure_reason='runtime_recovery',wait_reason=NULL,prepare_lease_expires_at=NULL
WHERE t.runtime_id=sqlc.arg(runtime_id)
 AND (t.prepare_lease_expires_at IS NULL OR t.prepare_lease_expires_at<=now())
 AND (
  (NOT sqlc.arg(recheck)::boolean AND t.status IN ('dispatched','waiting_local_directory') AND t.started_at IS NULL)
  OR (t.status='running' AND (
    (t.outcome->'diagnostics'->>'step'='recovery' AND t.outcome->'diagnostics'->>'process_state'='exited')
    OR (NOT sqlc.arg(recheck)::boolean AND (t.result->>'process_cleanup_capability'='museapp-process-cleanup-v1'
       OR EXISTS (SELECT 1 FROM agent_runtime r WHERE r.id=t.runtime_id AND r.provider='museapp')))
  ))
 ) RETURNING t.*;

-- name: GetRerunApproval :one
SELECT config_ref FROM run_dispatch_receipt
WHERE workspace_id=$1 AND issue_id=$2 AND actual_run_id=$3 AND purpose='rerun' AND config_ref IS NOT NULL;
