package handler

import (
	"context"
	"log/slog"

	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// withdrawLeaderCopyRuns cancels the runs a squad's shared leader has not
// started once the issue leaves the squad. They are queued on a member's own
// computer, which may be off for hours, so they would start on work the squad
// no longer has. As for an agent assignee, a workflow handoff leaves this to
// its own stop_previous_assignee_runs choice. Other squads keep their runs.
func (h *Handler) withdrawLeaderCopyRuns(ctx context.Context, prev, issue db.Issue, handoff bool, actorType, actorID string) {
	if handoff || prev.AssigneeType.String != "squad" || !prev.AssigneeID.Valid ||
		(issue.AssigneeType.String == "squad" && issue.AssigneeID == prev.AssigneeID) {
		return
	}
	actor := service.TaskCancellationActor{Type: actorType}
	if id, err := parseUUIDString(actorID); err == nil {
		actor.ID = id
		actor.Name = h.actorDisplayName(ctx, issue.WorkspaceID, actorType, id)
	}
	cancelled, err := h.TaskService.CancelUnclaimedLeaderCopyTasks(ctx, issue, prev.AssigneeID, actor)
	if err != nil {
		slog.Warn("cancel waiting squad leader runs failed",
			"issue_id", uuidToString(issue.ID), "squad_id", uuidToString(prev.AssigneeID), "error", err)
	} else if len(cancelled) > 0 {
		slog.Info("cancelled waiting squad leader runs",
			"issue_id", uuidToString(issue.ID), "squad_id", uuidToString(prev.AssigneeID), "count", len(cancelled))
	}
}
