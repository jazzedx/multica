package handler

import (
	"context"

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
	if !relayClaimBoundToTask(task, bound) || !user.Valid || !issue.Valid || !squad.Valid {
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
	for depth := 0; depth < 16; depth++ {
		if task.IssueID != issue || task.OriginatorUserID != user || task.AccountableUserID != user ||
			task.SquadID.Valid && task.SquadID != squad || task.UsageSquadID.Valid && task.UsageSquadID != squad ||
			task.ChatSessionID.Valid || task.DocID.Valid || task.AutopilotRunID.Valid || task.RuleVersionID.Valid ||
			task.ParentTaskID.Valid || task.EscalationForTaskID.Valid || task.RerunOfTaskID.Valid || task.RetryOfTaskID.Valid ||
			task.ChannelContextRevision.Valid ||
			(len(task.CoalescedCommentIds) > 0 && task.OriginatorSource.String != "comment_source" &&
				!(checkoutRead && task.OriginatorSource.String == "delegation")) {
			return poissonRun{}, false
		}
		var allowed bool
		err := h.DB.QueryRow(ctx, `SELECT NOT EXISTS (SELECT 1 FROM channel_task_delivery WHERE task_id=$1)
			AND ($2::boolean OR EXISTS (SELECT 1 FROM squad_member WHERE squad_id=$3 AND member_type='agent'
				AND member_id=$4 AND NOT use_personal_runtime))`, task.ID, task.IsLeaderTask || service.SquadDefinitionSource(task).Valid, squad, task.AgentID).Scan(&allowed)
		if err != nil || !allowed {
			return poissonRun{}, false
		}
		if task.IsLeaderTask {
			if task.SquadID != squad || task.AgentID != leader {
				return poissonRun{}, false
			}
		} else if service.SquadDefinitionSource(task).Valid {
			agent, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: task.AgentID, WorkspaceID: ws})
			if err != nil {
				return poissonRun{}, false
			}
			runtime, err := h.Queries.GetAgentRuntimeForWorkspace(ctx, db.GetAgentRuntimeForWorkspaceParams{ID: task.RuntimeID, WorkspaceID: ws})
			if err != nil {
				return poissonRun{}, false
			}
			if _, ok := h.squadDefinitionClaimAllowed(ctx, task, agent, runtime.OwnerID); !ok {
				return poissonRun{}, false
			}
		} else if task.AgentID == leader ||
			(task.OriginatorSource.String != "delegation" && task.OriginatorSource.String != "comment_source") {
			return poissonRun{}, false
		}
		var comment db.Comment
		if task.TriggerEvidenceKind.String == "comment" && task.TriggerCommentID.Valid && task.TriggerCommentID == task.TriggerEvidenceRefID {
			comment, err = h.Queries.GetCommentInWorkspace(ctx, db.GetCommentInWorkspaceParams{ID: task.TriggerCommentID, WorkspaceID: ws})
			if err != nil || comment.IssueID != issue || comment.DeletedAt.Valid || comment.ViaPluginID.Valid {
				return poissonRun{}, false
			}
		}
		if task.OriginatorSource.String == "trigger_owner" {
			// Only a member's own one-shot request to the assigned leader
			// covers a checkout. Never infer authority from attribution.
			if !checkoutRead || !task.IsLeaderTask || task.InitiatorUserID.Valid ||
				task.DelegatedFromTaskID.Valid || task.TriggerCommentID.Valid ||
				task.TriggerEvidenceKind.String != "issue_wakeup" || !task.TriggerEvidenceRefID.Valid || h.TaskService == nil {
				return poissonRun{}, false
			}
			w, err := (&service.IssueWakeupService{Tasks: h.TaskService}).VerifiedClaimWakeup(ctx, task)
			if err != nil || w.ID != task.TriggerEvidenceRefID || w.WorkspaceID != ws || w.LastTaskID != task.ID ||
				w.SystemRule.Valid || w.SourceTaskID.Valid || w.ParentCommentID.Valid ||
				w.Kind != "at" || w.Mode != "once" || w.Enabled || w.FireCount != 1 {
				return poissonRun{}, false
			}
			bound.User, bound.Issue, bound.Squad = uuidToString(user), uuidToString(issue), uuidToString(squad)
			return h.acceptRelayIssueRun(ctx, bound)
		}
		if task.OriginatorSource.String == "direct_human" && !task.DelegatedFromTaskID.Valid {
			assigned := task.IsLeaderTask && task.TriggerEvidenceKind.String == "issue_assignment" && !task.TriggerCommentID.Valid && task.TriggerEvidenceRefID == issue
			if assigned {
				// A direct issue assignment is authoritative even when the
				// dispatcher did not populate initiator_user_id. If it is
				// populated, it must still identify the same member.
				if task.InitiatorUserID.Valid && task.InitiatorUserID != user {
					return poissonRun{}, false
				}
			} else if task.InitiatorUserID != user || !(comment.AuthorType == "member" && comment.AuthorID == user && !comment.SourceTaskID.Valid) {
				return poissonRun{}, false
			}
			bound.User, bound.Issue, bound.Squad = uuidToString(user), uuidToString(issue), uuidToString(squad)
			return h.acceptRelayIssueRun(ctx, bound)
		}
		// A reply can itself follow a wakeup. Recheck its entire chain
		// just like a delegation, including the original member action.
		if (task.OriginatorSource.String != "delegation" && task.OriginatorSource.String != "comment_source") ||
			task.InitiatorUserID.Valid || !task.DelegatedFromTaskID.Valid ||
			comment.AuthorType != "agent" || comment.SourceTaskID != task.DelegatedFromTaskID {
			return poissonRun{}, false
		}
		// A single receipt can include multiple replies. Only accept live
		// comments made by the same agent in the exact same source run.
		if len(task.CoalescedCommentIds) > 0 {
			err := h.DB.QueryRow(ctx, `SELECT NOT EXISTS (
				SELECT 1 FROM unnest($1::uuid[]) AS input(id)
				WHERE NOT EXISTS (
					SELECT 1 FROM comment c WHERE c.id=input.id AND c.workspace_id=$2
					  AND c.issue_id=$3 AND c.author_type='agent' AND c.author_id=$4
					  AND c.source_task_id=$5 AND c.deleted_at IS NULL AND c.via_plugin_id IS NULL
				))`, task.CoalescedCommentIds, ws, issue, comment.AuthorID, task.DelegatedFromTaskID).Scan(&allowed)
			if err != nil || !allowed {
				return poissonRun{}, false
			}
		}
		task, err = h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: task.DelegatedFromTaskID, WorkspaceID: ws})
		if err != nil || task.AgentID != comment.AuthorID || !h.CanActFor(ctx, ws, task.AgentID, user) {
			return poissonRun{}, false
		}
	}
	return poissonRun{}, false
}
