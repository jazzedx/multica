package runrecovery

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

type Receipt struct {
	RequestID           string                  `json:"request_id"`
	WorkspaceID         string                  `json:"workspace_id"`
	IssueID             string                  `json:"issue_id"`
	SourceRunID         string                  `json:"source_run_id,omitempty"`
	Purpose             string                  `json:"purpose"`
	Generation          int64                   `json:"generation"`
	TargetAgentID       string                  `json:"target_agent_id"`
	RequestedRunID      string                  `json:"requested_run_id,omitempty"`
	ActualRunID         string                  `json:"actual_run_id,omitempty"`
	RuntimeID           string                  `json:"runtime_id,omitempty"`
	ParentRunID         string                  `json:"parent_run_id,omitempty"`
	RelationKind        string                  `json:"relation_kind"`
	ResumeStatus        runoutcome.ResumeStatus `json:"resume_status"`
	ResumeReason        string                  `json:"resume_reason,omitempty"`
	ResumeRequested     *bool                   `json:"resume_requested"`
	Resumed             *bool                   `json:"resumed"`
	ResumeRejected      *bool                   `json:"resume_rejected"`
	WorkDirMatches      *bool                   `json:"work_dir_matches"`
	RequestedSessionRef string                  `json:"requested_session_ref,omitempty"`
	ActualSessionRef    string                  `json:"actual_session_ref,omitempty"`
	BlockedReason       string                  `json:"blocked_reason,omitempty"`
	EffectState         string                  `json:"effect_state"`
	ReceiptRef          string                  `json:"receipt_ref,omitempty"`
	EvidenceRevision    int                     `json:"evidence_revision"`
	CreatedAt           time.Time               `json:"created_at"`
	UpdatedAt           time.Time               `json:"updated_at"`
}

// Resolve both sides against this *same* authorized issue. Even a cross-issue
// child or recovery comment cannot disclose the parent run. Old tasks have
// read-only run handles, never invented evidence of an original request.
const receiptQuery = `
WITH runs AS MATERIALIZED (
 SELECT t.id,t.agent_id,t.runtime_id,t.status,t.outcome,t.failure_reason,
 t.created_at,t.completed_at,t.started_at,t.parent_task_id,t.session_id,
 t.originator_user_id,t.issue_snapshot->'resume_guard' AS guard,
 COALESCE(c.source_task_id,t.rerun_of_task_id,t.retry_of_task_id,t.delegated_from_task_id,t.parent_task_id) AS source,
 CASE WHEN c.id IS NOT NULL THEN 'delegated_failure'
 WHEN t.rerun_of_task_id IS NOT NULL THEN 'rerun' WHEN t.retry_of_task_id IS NOT NULL THEN 'retry'
 WHEN t.trigger_evidence_kind='issue_wakeup' THEN 'wakeup'
 WHEN t.delegated_from_task_id IS NOT NULL THEN 'delegation' ELSE 'run' END AS kind
 FROM agent_task_queue t
 JOIN issue i ON t.issue_id=i.id AND i.workspace_id=$1
 JOIN agent a ON t.agent_id=a.id AND a.workspace_id=i.workspace_id
 LEFT JOIN comment c ON c.id=t.trigger_comment_id AND c.workspace_id=i.workspace_id AND c.issue_id=i.id
 AND c.author_type='system' AND c.type='progress_update' AND c.source_task_id IS NOT NULL
 WHERE t.issue_id=$2
), requests AS MATERIALIZED (
 SELECT r.request_id,r.source_run_id,r.purpose,r.generation,r.target_agent_id,r.created_at,r.updated_at,
 COALESCE(r.actual_run_id,p.actual_run_id,e.task_id) AS actual,
 COALESCE(p.request_id,r.request_id) AS primary_ref,
 CASE WHEN e.processed_at IS NOT NULL AND e.task_id IS NULL THEN 'cancelled'
 WHEN r.event_id IS NOT NULL AND e.id IS NULL THEN 'effect_unknown'
 ELSE COALESCE(r.blocked_reason,'') END AS blocked
 FROM run_dispatch_receipt r
 LEFT JOIN issue_wakeup_receipt e ON r.event_id=e.id
 LEFT JOIN run_dispatch_receipt p ON p.workspace_id=r.workspace_id AND p.issue_id=r.issue_id AND p.request_id=r.step_key
 AND p.purpose='wakeup' AND r.purpose='wakeup'
 WHERE r.workspace_id=$1 AND r.issue_id=$2 AND r.purpose IN ('wakeup','rerun')
), all_requests AS (
 SELECT * FROM requests
 UNION ALL
 SELECT 'run.'||t.id,t.source,t.kind,1,t.agent_id,t.created_at,t.created_at,t.id,'run.'||t.id,''
 FROM runs t WHERE NOT EXISTS(SELECT 1 FROM requests r WHERE r.actual=t.id)
)
SELECT r.request_id,s.id,r.purpose,r.generation,r.target_agent_id,t.id,t.runtime_id,parent.id,
 req.id,t.status,t.outcome,t.failure_reason,t.guard,t.session_id,t.originator_user_id,r.primary_ref,r.blocked,
 r.created_at,GREATEST(r.updated_at,t.completed_at,t.started_at)
FROM all_requests r
LEFT JOIN runs t ON t.id=r.actual AND t.agent_id=r.target_agent_id
LEFT JOIN runs s ON s.id=r.source_run_id
LEFT JOIN runs parent ON parent.id=t.parent_task_id
LEFT JOIN runs req ON req.id::text=t.guard->>'requested' AND req.agent_id=t.agent_id
WHERE (r.actual IS NULL OR t.id IS NOT NULL) AND (
 ($3::uuid IS NOT NULL AND ($3=t.id OR $3=s.id OR $3=req.id))
 OR ($3::uuid IS NULL AND r.request_id=$4))
ORDER BY r.created_at DESC, r.request_id LIMIT 128`

func Receipts(ctx context.Context, conn db.DBTX, issue db.Issue, run pgtype.UUID, key, viewer string) ([]Receipt, error) {
	if !strings.HasPrefix(key, "run.") && !strings.HasPrefix(key, "key.") {
		key = RequestID(key)
	}
	rows, err := conn.Query(ctx, receiptQuery, issue.WorkspaceID, issue.ID, run, key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Receipt{}
	for rows.Next() {
		var r Receipt
		var src, agent, actual, runtime, parent, requested, owner pgtype.UUID
		var status, failure, session pgtype.Text
		var outcome, claim []byte
		if err = rows.Scan(&r.RequestID, &src, &r.Purpose, &r.Generation, &agent, &actual, &runtime, &parent, &requested, &status, &outcome, &failure, &claim, &session, &owner, &r.ReceiptRef, &r.BlockedReason, &r.CreatedAt, &r.UpdatedAt); err != nil {
			return nil, err
		}
		r.WorkspaceID = id(issue.WorkspaceID)
		r.IssueID = id(issue.ID)
		r.SourceRunID = id(src)
		r.TargetAgentID = id(agent)
		r.ActualRunID = id(actual)
		r.RuntimeID = id(runtime)
		r.RequestedRunID = id(requested)
		r.ParentRunID = id(parent)
		r.RelationKind = r.Purpose
		r.EvidenceRevision = 1
		var evidence runoutcome.Outcome
		var g guard
		_ = json.Unmarshal(outcome, &evidence)
		_ = json.Unmarshal(claim, &g)
		if viewer != "" && viewer == id(owner) {
			if requested.Valid {
				r.RequestedSessionRef = g.Session
			}
			r.ActualSessionRef = sessionRef(issue.WorkspaceID, issue.ID, session.String)
		}
		r.evidence(evidence, g, status.String, failure.String)
		out = append(out, r)
	}
	return out, rows.Err()
}

func (r *Receipt) evidence(o runoutcome.Outcome, g guard, status, failure string) {
	r.EffectState = "unknown"
	switch status {
	case "queued", "deferred", "dispatched", "waiting_local_directory":
		r.EffectState = "queued"
	case "running":
		r.EffectState = "started"
	case "completed", "cancelled", "failed":
		r.EffectState = status
	case "":
		if r.BlockedReason == "" {
			r.BlockedReason = "awaiting_dispatch"
		}
	}
	if failure == taskfailure.ReasonAgentProviderQuotaLimit.String() {
		r.BlockedReason = "quota_exhausted"
	}
	if status == "cancelled" {
		r.BlockedReason = "cancelled"
	}
	if o.Diagnostics != nil && o.Diagnostics.Step == "recovery" {
		switch o.Diagnostics.ProcessState {
		case "running":
			r.BlockedReason = "process_running"
		case "exited":
			r.BlockedReason = "effect_unknown"
		default:
			r.BlockedReason = "process_unknown"
		}
	}
	r.ResumeStatus = runoutcome.ResumeUnknown
	switch o.ResumeStatus {
	case runoutcome.ResumeNotRequested, runoutcome.ResumeRejected, runoutcome.ResumeNewSession, runoutcome.ResumeResumed:
		r.ResumeStatus = o.ResumeStatus
	}
	r.ResumeRequested = o.ResumeRequested
	r.Resumed = o.Resumed
	r.ResumeRejected = o.ResumeRejected
	r.WorkDirMatches = o.WorkDirMatches
	reason := o.ResumeReason
	if g.Rejected != "" {
		reason = g.Rejected
		yes, no := true, false
		r.ResumeRequested = &yes
		r.ResumeRejected = &yes
		r.Resumed = &no
		if r.ResumeStatus != runoutcome.ResumeNewSession {
			r.ResumeStatus = runoutcome.ResumeRejected
		}
	}
	switch reason {
	case "identity_changed", "configuration_changed", "role_changed", "permission_changed", "working_directory_changed", "session_unavailable", "session_changed", "fresh_session_fallback", "resume_rejected":
		r.ResumeReason = reason
	}
}
