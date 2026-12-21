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
func (h *Handler) squadGitPrincipal(ctx context.Context, task db.AgentTaskQueue, bound poissonRun) (poissonRun, bool) {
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
			(task.OriginatorSource.String != "comment_source" && len(task.CoalescedCommentIds) > 0) {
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
		if task.OriginatorSource.String == "comment_source" {
			if task.InitiatorUserID.Valid || !task.DelegatedFromTaskID.Valid ||
				comment.AuthorType != "agent" || comment.SourceTaskID != task.DelegatedFromTaskID {
				return poissonRun{}, false
			}
			parent, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: task.DelegatedFromTaskID, WorkspaceID: ws})
			if err != nil || parent.AgentID != comment.AuthorID || parent.IssueID != issue ||
				!parent.OriginatorUserID.Valid || parent.OriginatorUserID != user ||
				!h.CanActFor(ctx, ws, parent.AgentID, user) {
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
		if task.OriginatorSource.String != "delegation" || task.InitiatorUserID.Valid || !task.DelegatedFromTaskID.Valid ||
			comment.AuthorType != "agent" || comment.SourceTaskID != task.DelegatedFromTaskID {
			return poissonRun{}, false
		}
		task, err = h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: task.DelegatedFromTaskID, WorkspaceID: ws})
		if err != nil || task.AgentID != comment.AuthorID || !h.CanActFor(ctx, ws, task.AgentID, user) {
			return poissonRun{}, false
		}
	}
	return poissonRun{}, false
}
