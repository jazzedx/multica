package handler

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// queuedLeaderReason goes with a queued squad run. runtime_offline says that
// the run waits for the computer the leader's personal copy is bound to.
func (h *Handler) queuedLeaderReason(ctx context.Context, squad db.Squad, leaderID pgtype.UUID) DispatchReasonCode {
	if leaderID == squad.LeaderID {
		return ReasonQueued
	}
	leader, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: leaderID, WorkspaceID: squad.WorkspaceID})
	if err != nil {
		return ReasonQueued
	}
	verdict, err := service.AgentReadiness(ctx, h.runtimeLookup(obsmetrics.RuntimeLookupSourceIssue), leader)
	if err != nil || verdict.Ready() {
		return ReasonQueued
	}
	return ReasonRuntimeOffline
}

// createdRunReason is queuedLeaderReason for the run a create started.
func (h *Handler) createdRunReason(ctx context.Context, issue db.Issue, taskID pgtype.UUID) DispatchReasonCode {
	if issue.AssigneeType.String != "squad" {
		return ReasonQueued
	}
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: issue.AssigneeID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return ReasonQueued
	}
	task, err := h.Queries.GetAgentTask(ctx, taskID)
	if err != nil {
		return ReasonQueued
	}
	return h.queuedLeaderReason(ctx, squad, task.AgentID)
}
