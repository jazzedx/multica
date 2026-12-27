package handler

import (
	"context"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A squad ID is routing metadata, never proof of permission. Recheck the
// current assignment and the entire comment chain on every Git exchange.
// This does not grant access to other personal tools.
func (h *Handler) squadGitPrincipal(ctx context.Context, task db.AgentTaskQueue, bound poissonRun, checkoutRead bool) (poissonRun, bool) {
	user, issue, squad := task.OriginatorUserID, task.IssueID, task.SquadID
	if !squad.Valid {
		squad = task.UsageSquadID
	}
	if bound.Task != task.ID.String() || !relayClaimBoundToTask(task, bound) || !user.Valid || !issue.Valid || !squad.Valid {
		return poissonRun{}, false
	}
	ws := parseUUID(bound.Workspace)
	var leader pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT s.leader_id FROM issue i
		JOIN squad s ON i.assignee_type='squad' AND i.assignee_id=s.id AND i.workspace_id=s.workspace_id
		WHERE i.workspace_id=$1 AND i.id=$2 AND s.id=$3 AND s.archived_at IS NULL`, ws, issue, squad).Scan(&leader)
	if err != nil {
		return poissonRun{}, false
	}
	proof := squadGitProof{
		h: h, user: user, issue: issue, squad: db.Squad{ID: squad, WorkspaceID: ws, LeaderID: leader},
		checkoutRead: checkoutRead,
	}
	if !proof.verify(ctx, task) {
		return poissonRun{}, false
	}
	bound.User, bound.Issue, bound.Squad = uuidToString(user), uuidToString(issue), uuidToString(squad)
	return h.acceptRelayIssueRun(ctx, bound)
}

type squadGitProof struct {
	h            *Handler
	user, issue  pgtype.UUID
	squad        db.Squad
	checkoutRead bool
}

// Long read-only handoffs must reach a real member action. Detect cycles by
// task ID, since the same agents can take turns many times. Keep the existing
// bound for pushes and code-host operations.
func (p squadGitProof) verify(ctx context.Context, task db.AgentTaskQueue) bool {
	seen := make(map[pgtype.UUID]bool)
	for p.checkoutRead || len(seen) < 16 {
		if ctx.Err() != nil || seen[task.ID] {
			return false
		}
		seen[task.ID] = true
		// A system retry (CreateRetryTask) clones its source row with the same
		// attribution and evidence. It may present the source's authority only
		// while both rows agree on every field that authority is checked
		// against; the retry row itself stays the bound task.
		if task.RetryOfTaskID.Valid || task.ParentTaskID.Valid {
			source, ok := p.retrySource(ctx, task)
			if !ok {
				return false
			}
			task = source
			continue
		}
		if !p.validTask(ctx, task) {
			return false
		}
		if task.OriginatorSource.String == "trigger_owner" {
			w, ok := p.wakeup(ctx, task)
			if !ok {
				return false
			}
			if w.Kind == "at" {
				return !w.SourceTaskID.Valid && !task.DelegatedFromTaskID.Valid
			}
			// Follow the completed worker through its dispatch comment to
			// the registering leader, then trace that leader's own authority.
			task, ok = p.wakeupSource(ctx, task, w)
			if !ok {
				return false
			}
			continue
		}
		if task.OriginatorSource.String == "direct_human" && !task.DelegatedFromTaskID.Valid &&
			task.IsLeaderTask && task.TriggerEvidenceKind.String == "issue_assignment" &&
			!task.TriggerCommentID.Valid && task.TriggerEvidenceRefID == p.issue {
			return !task.InitiatorUserID.Valid || task.InitiatorUserID == p.user
		}
		if task.TriggerEvidenceKind.String != "comment" || !task.TriggerCommentID.Valid ||
			task.TriggerCommentID != task.TriggerEvidenceRefID {
			return false
		}
		comment, ok := p.comment(ctx, task.TriggerCommentID)
		if !ok {
			return false
		}
		if task.OriginatorSource.String == "direct_human" && !task.DelegatedFromTaskID.Valid {
			return task.InitiatorUserID == p.user && comment.AuthorType == "member" &&
				comment.AuthorID == p.user && !comment.SourceTaskID.Valid
		}
		if (task.OriginatorSource.String != "delegation" && task.OriginatorSource.String != "comment_source") ||
			task.InitiatorUserID.Valid || !task.DelegatedFromTaskID.Valid ||
			comment.AuthorType != "agent" || comment.SourceTaskID != task.DelegatedFromTaskID {
			return false
		}
		source, ok := p.source(ctx, task.DelegatedFromTaskID)
		if !ok || source.AgentID != comment.AuthorID || !p.replies(ctx, task, comment, source) {
			return false
		}
		task = source
	}
	return false
}

func (p squadGitProof) validTask(ctx context.Context, task db.AgentTaskQueue) bool {
	if task.IssueID != p.issue || task.OriginatorUserID != p.user || task.AccountableUserID != p.user ||
		task.SquadID.Valid && task.SquadID != p.squad.ID || task.UsageSquadID.Valid && task.UsageSquadID != p.squad.ID ||
		task.ChatSessionID.Valid || task.DocID.Valid || task.AutopilotRunID.Valid || task.RuleVersionID.Valid ||
		task.ParentTaskID.Valid || task.EscalationForTaskID.Valid || task.RerunOfTaskID.Valid || task.RetryOfTaskID.Valid ||
		task.ChannelContextRevision.Valid ||
		(len(task.CoalescedCommentIds) > 0 && task.OriginatorSource.String != "comment_source" &&
			!(p.checkoutRead && task.OriginatorSource.String == "delegation")) {
		return false
	}
	var allowed bool
	definition := service.SquadDefinitionSource(task).Valid
	err := p.h.DB.QueryRow(ctx, `SELECT NOT EXISTS (SELECT 1 FROM channel_task_delivery WHERE task_id=$1)
		AND ($2::boolean OR EXISTS (SELECT 1 FROM squad_member WHERE squad_id=$3 AND member_type='agent'
			AND member_id=$4 AND NOT use_personal_runtime))`, task.ID, task.IsLeaderTask || definition, p.squad.ID, task.AgentID).Scan(&allowed)
	if err != nil || !allowed {
		return false
	}
	if task.IsLeaderTask {
		return p.h.currentSquadLeaderTask(ctx, task, p.squad)
	}
	if definition {
		return p.h.currentSquadDefinition(ctx, task, p.squad.WorkspaceID)
	}
	return task.AgentID != p.squad.LeaderID &&
		(task.OriginatorSource.String == "delegation" || task.OriginatorSource.String == "comment_source")
}

// retrySource resolves the task a system retry continues. CreateRetryTask
// clones the source row's attribution, trigger evidence and coalesced
// comments, so a retry may stand on the source's evidence only while both
// rows agree on every field the proof checks.
func (p squadGitProof) retrySource(ctx context.Context, task db.AgentTaskQueue) (db.AgentTaskQueue, bool) {
	if !task.RetryOfTaskID.Valid || task.ParentTaskID != task.RetryOfTaskID {
		return db.AgentTaskQueue{}, false
	}
	source, err := p.h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{
		ID:          task.RetryOfTaskID,
		WorkspaceID: p.squad.WorkspaceID,
	})
	if err != nil || !sameSquadGitAttribution(task, source) {
		return db.AgentTaskQueue{}, false
	}
	return source, true
}

// validRetryTask checks a task reached through another task's reference (a
// delegation source, coalesced sibling, or wakeup worker). A retried task
// resolves to the source it continues before the live squad checks run.
func (p squadGitProof) validRetryTask(ctx context.Context, task db.AgentTaskQueue) bool {
	for depth := 0; task.RetryOfTaskID.Valid || task.ParentTaskID.Valid; depth++ {
		if depth >= 16 {
			return false
		}
		source, ok := p.retrySource(ctx, task)
		if !ok {
			return false
		}
		task = source
	}
	return p.validTask(ctx, task)
}

func sameSquadGitAttribution(a, b db.AgentTaskQueue) bool {
	return a.IssueID == b.IssueID && a.AgentID == b.AgentID &&
		a.SquadID == b.SquadID && a.UsageSquadID == b.UsageSquadID &&
		a.OriginatorUserID == b.OriginatorUserID && a.AccountableUserID == b.AccountableUserID &&
		a.InitiatorUserID == b.InitiatorUserID && a.OriginatorSource == b.OriginatorSource &&
		a.DelegatedFromTaskID == b.DelegatedFromTaskID && a.IsLeaderTask == b.IsLeaderTask &&
		a.TriggerEvidenceKind == b.TriggerEvidenceKind && a.TriggerEvidenceRefID == b.TriggerEvidenceRefID &&
		a.TriggerCommentID == b.TriggerCommentID &&
		a.ChatSessionID == b.ChatSessionID && a.DocID == b.DocID &&
		a.AutopilotRunID == b.AutopilotRunID && a.RuleVersionID == b.RuleVersionID &&
		a.ChannelContextRevision == b.ChannelContextRevision &&
		a.EscalationForTaskID == b.EscalationForTaskID &&
		slices.Equal(a.CoalescedCommentIds, b.CoalescedCommentIds)
}

func (p squadGitProof) source(ctx context.Context, id pgtype.UUID) (db.AgentTaskQueue, bool) {
	ws := p.squad.WorkspaceID
	task, err := p.h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: id, WorkspaceID: ws})
	return task, err == nil && p.h.CanActFor(ctx, ws, task.AgentID, p.user)
}

func (p squadGitProof) comment(ctx context.Context, id pgtype.UUID) (db.Comment, bool) {
	c, err := p.h.Queries.GetCommentInWorkspace(ctx, db.GetCommentInWorkspaceParams{ID: id, WorkspaceID: p.squad.WorkspaceID})
	return c, err == nil && c.IssueID == p.issue && !c.DeletedAt.Valid && !c.ViaPluginID.Valid
}

func (p squadGitProof) wakeup(ctx context.Context, task db.AgentTaskQueue) (db.IssueWakeup, bool) {
	if !p.checkoutRead || !task.IsLeaderTask || task.InitiatorUserID.Valid || task.TriggerCommentID.Valid ||
		task.TriggerEvidenceKind.String != "issue_wakeup" || !task.TriggerEvidenceRefID.Valid || p.h.TaskService == nil {
		return db.IssueWakeup{}, false
	}
	w, err := (&service.IssueWakeupService{Tasks: p.h.TaskService}).VerifiedClaimWakeup(ctx, task)
	return w, err == nil && w.ID == task.TriggerEvidenceRefID && w.WorkspaceID == p.squad.WorkspaceID &&
		w.LastTaskID == task.ID && !w.SystemRule.Valid && !w.ParentCommentID.Valid &&
		w.Mode == "once" && !w.Enabled && w.FireCount == 1
}

// Only a direct worker dispatched by this leader can supply an additional
// branch. Its dispatch comment and the common ancestor are checked by verify.
func (p squadGitProof) directWorker(t db.AgentTaskQueue) bool {
	return !t.IsLeaderTask && t.UsageSquadID == p.squad.ID && t.OriginatorSource.String == "delegation" &&
		!t.InitiatorUserID.Valid && t.DelegatedFromTaskID.Valid &&
		t.TriggerEvidenceKind.String == "comment" && t.TriggerCommentID.Valid &&
		t.TriggerEvidenceRefID == t.TriggerCommentID && len(t.CoalescedCommentIds) == 0
}

// Match the live receipt, not just a task ID or the copied wakeup context.
// A timeout, manual fire or unrelated completion cannot stand in for it.
func (p squadGitProof) wakeupSource(ctx context.Context, task db.AgentTaskQueue, w db.IssueWakeup) (db.AgentTaskQueue, bool) {
	if w.Kind != "event" || !w.FilterTaskID.Valid || !w.SourceTaskID.Valid || w.SourceTaskID != task.DelegatedFromTaskID ||
		w.FilterAgentID.Valid || w.FilterActorType.Valid || w.FilterActorID.Valid || len(w.Condition) > 0 ||
		w.TimedOutAt.Valid || !slices.Contains(w.EventTypes, "task.completed") {
		return db.AgentTaskQueue{}, false
	}
	worker, ok := p.source(ctx, w.FilterTaskID)
	if !ok || worker.Status != "completed" || worker.DelegatedFromTaskID != w.SourceTaskID || !p.directWorker(worker) || !p.validRetryTask(ctx, worker) {
		return db.AgentTaskQueue{}, false
	}
	dispatch, ok := p.comment(ctx, worker.TriggerCommentID)
	if !ok || dispatch.AuthorType != "agent" || dispatch.AuthorID != task.AgentID || dispatch.SourceTaskID != w.SourceTaskID {
		return db.AgentTaskQueue{}, false
	}
	var completed bool
	err := p.h.DB.QueryRow(ctx, `SELECT count(*) = 1 AND bool_and(
			processed_at IS NOT NULL AND event_type='task.completed' AND event_key=$4::uuid::text || ':completed'
			AND payload @> jsonb_build_object('event_type',event_type,'status','completed',
				'task_id',$4::uuid,'source_task_id',$4::uuid,'agent_id',$5::uuid,'workspace_id',$6::uuid,'issue_id',$7::uuid)
			AND ($8::jsonb #> '{wakeup_evidence,facts}') =
				jsonb_build_array(jsonb_build_object('event_type',event_type,'payload',payload)))
		FROM issue_wakeup_receipt WHERE wakeup_id=$1 AND revision=$2 AND task_id=$3`,
		w.ID, w.Revision, task.ID, worker.ID, worker.AgentID, w.WorkspaceID, p.issue, task.Context).Scan(&completed)
	if err != nil || !completed {
		return db.AgentTaskQueue{}, false
	}
	leader, ok := p.source(ctx, w.SourceTaskID)
	return leader, ok && leader.IsLeaderTask && leader.AgentID == task.AgentID
}

func (p squadGitProof) replies(ctx context.Context, task db.AgentTaskQueue, main db.Comment, source db.AgentTaskQueue) bool {
	mixed := false
	for _, id := range task.CoalescedCommentIds {
		c, ok := p.comment(ctx, id)
		if !ok || c.AuthorType != "agent" {
			return false
		}
		if c.AuthorID == source.AgentID {
			if c.SourceTaskID != source.ID {
				return false
			}
			continue
		}
		// Different authors must be siblings answering the very same
		// leader comment. The primary worker is checked on the next hop.
		if !p.checkoutRead || !task.IsLeaderTask || !c.SourceTaskID.Valid ||
			!p.directWorker(source) || main.ParentID != source.TriggerCommentID ||
			c.ParentID != main.ParentID {
			return false
		}
		sibling, ok := p.source(ctx, c.SourceTaskID)
		if !ok || sibling.AgentID != c.AuthorID || !p.directWorker(sibling) ||
			sibling.DelegatedFromTaskID != source.DelegatedFromTaskID ||
			sibling.TriggerCommentID != source.TriggerCommentID || !p.validRetryTask(ctx, sibling) {
			return false
		}
		mixed = true
	}
	if !mixed {
		return true
	}
	leader, ok := p.source(ctx, source.DelegatedFromTaskID)
	return ok && leader.IsLeaderTask && leader.AgentID == task.AgentID
}
