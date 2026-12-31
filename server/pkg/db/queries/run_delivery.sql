-- name: AppendRunDelivery :exec
INSERT INTO run_delivery_revision
(workspace_id,issue_id,task_id,revision,kind,author_type,author_id,request_id,payload)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9);

-- name: GetRunDeliveryRequest :one
SELECT * FROM run_delivery_revision
WHERE workspace_id=$1 AND issue_id=$2 AND task_id=$3 AND request_id=$4;

-- name: GetCurrentRunDelivery :many
SELECT d.* FROM run_delivery_revision d
WHERE d.workspace_id=$1 AND d.issue_id=$2 AND d.task_id=$3
AND d.revision=(
   SELECT max(v.revision) FROM run_delivery_revision v
   WHERE v.workspace_id=$1 AND v.issue_id=$2 AND v.task_id=$3
);

-- name: CheckRunDeliveryAttachments :one
SELECT count(*) FROM attachment
WHERE workspace_id=$1 AND issue_id=$2 AND id=ANY(sqlc.arg(ids)::uuid[])
AND chat_session_id IS NULL AND chat_message_id IS NULL
AND source_context_id IS NULL AND task_id IS NULL AND comment_id IS NULL
AND feedback_id IS NULL AND feedback_comment_id IS NULL;

-- name: CheckRunDeliveryLeader :one
-- A source run and its worker must still belong to this issue's active squad.
SELECT EXISTS (
  SELECT 1 FROM agent_task_queue l
  JOIN agent a ON a.id=l.agent_id
  JOIN squad s ON s.id=l.squad_id AND s.workspace_id=a.workspace_id
  JOIN issue i ON i.id=l.issue_id AND i.workspace_id=s.workspace_id
  JOIN agent_task_queue w ON w.delegated_from_task_id=l.id AND w.issue_id=i.id
  JOIN agent worker ON worker.id=w.agent_id AND worker.workspace_id=i.workspace_id
  WHERE i.workspace_id = @workspace_id AND i.id = @issue_id AND i.assignee_type='squad' AND i.assignee_id=s.id
    AND s.archived_at IS NULL AND a.archived_at IS NULL AND worker.archived_at IS NULL
    AND l.is_leader_task AND l.id = @leader_run_id AND l.agent_id = @leader_agent_id AND l.status='running'
    AND (s.leader_id=a.id OR s.leader_id=a.definition_source_id)
    AND w.id = @worker_run_id AND (w.squad_id IS NULL OR w.squad_id=s.id)
    AND EXISTS (SELECT 1 FROM squad_member sm WHERE sm.squad_id=s.id AND sm.member_type='agent'
        AND (sm.member_id=worker.id OR sm.member_id=worker.definition_source_id))
) AS allowed;

-- name: RunDeliveryFeedbackIDs :many
SELECT f.id FROM experience_feedback f
WHERE (f.workspace_id = @workspace_id OR f.source_workspace_id = @workspace_id)
AND (f.linked_issue_id = @issue_id OR @issue_id::uuid = ANY(f.additional_issue_ids))
ORDER BY f.id;

-- name: RunDeliveryVerificationPending :one
-- A task review never certifies its feedback. Require the same set of links
-- and a human verification after the last check and the last link change.
WITH attached AS (
 SELECT f.id,f.workspace_id,f.status FROM experience_feedback f
 WHERE (f.workspace_id = @workspace_id OR f.source_workspace_id = @workspace_id)
   AND (f.linked_issue_id = @issue_id OR @issue_id::uuid = ANY(f.additional_issue_ids))
)
SELECT (ARRAY(SELECT attached.id FROM attached ORDER BY attached.id) <> sqlc.arg(expected_ids)::uuid[]
 OR EXISTS (
 SELECT 1 FROM attached f
 WHERE f.status <> 'closed' OR NOT EXISTS (
      SELECT 1 FROM experience_feedback_event e
      WHERE e.feedback_id=f.id AND e.workspace_id=f.workspace_id
       AND e.to_status='closed' AND e.actor_type='member'
       AND e.payload->>'action'='verify_pass' AND e.created_at >= @received_at::timestamptz
       AND NOT EXISTS (SELECT 1 FROM experience_feedback_event newer
         WHERE newer.feedback_id=e.feedback_id AND newer.workspace_id=e.workspace_id
           AND newer.created_at >= e.created_at AND newer.id <> e.id
           AND (newer.to_status IS NOT NULL OR newer.payload->>'action' IN ('link_issue','add_issue','remove_issue')))
   )
 ))::boolean AS pending;

-- name: RunDeliveryBaseline :one
-- Used only for stale-write rejection under the issue lock. Never project a
-- hidden run or its contents into the viewer's response.
SELECT d.task_id, d.revision, COALESCE(d.payload->'change'->>'track','')::text AS track,
       (candidate.created_at >= source.created_at)::boolean AS can_supersede
FROM run_delivery_revision d
JOIN agent_task_queue source ON source.id=d.task_id AND source.issue_id=d.issue_id
JOIN agent_task_queue candidate ON candidate.id = @task_id AND candidate.issue_id=d.issue_id
WHERE d.workspace_id = @workspace_id AND d.issue_id = @issue_id AND d.kind='delivery'
ORDER BY d.created_at DESC,d.task_id DESC,d.revision DESC LIMIT 1;

-- name: LatestVisibleRunDelivery :one
SELECT d.task_id FROM run_delivery_revision d
JOIN agent_task_queue t ON t.id=d.task_id AND t.issue_id=d.issue_id
JOIN agent a ON a.id=t.agent_id AND a.workspace_id=d.workspace_id
WHERE d.workspace_id = @workspace_id AND d.issue_id = @issue_id AND d.kind='delivery'
AND NOT (t.agent_id=ANY(sqlc.arg(hidden_agent_ids)::uuid[]))
AND NOT (d.author_type='agent' AND d.author_id=ANY(sqlc.arg(hidden_agent_ids)::uuid[]))
ORDER BY d.created_at DESC, d.task_id DESC, d.revision DESC LIMIT 1;
