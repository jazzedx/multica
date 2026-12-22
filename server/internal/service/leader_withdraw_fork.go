package service

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// CancelUnclaimedLeaderCopyTasks is CancelUnclaimedAssignmentTasks for the
// leader runs a squad holds on an issue through personal copies of its shared
// leader, the present one or one it had before. Runs of any other leader, a
// personal copy the squad itself names as its leader included, and runs a daemon
// has claimed are left alone. The settlement commits with the cancel.
func (s *TaskService) CancelUnclaimedLeaderCopyTasks(ctx context.Context, issue db.Issue, squadID pgtype.UUID, actor TaskCancellationActor) ([]db.AgentTaskQueue, error) {
	var cancelled []db.AgentTaskQueue
	if err := s.runInTx(ctx, func(qtx *db.Queries) error {
		var err error
		cancelled, err = qtx.CancelUnclaimedLeaderCopyTasks(ctx, db.CancelUnclaimedLeaderCopyTasksParams{
			CancelledByType: pgtype.Text{String: actor.Type, Valid: actor.Type != ""},
			CancelledByID:   actor.ID,
			CancelledByName: pgtype.Text{String: util.SanitizeTextForPostgres(actor.Name), Valid: actor.Name != ""},
			IssueID:         issue.ID,
			SquadID:         squadID,
		})
		if err != nil {
			return err
		}
		return SettleTerminalTaskState(ctx, qtx, cancelled...)
	}); err != nil {
		return nil, err
	}
	if len(cancelled) > 0 {
		s.BroadcastCancelledTasks(ctx, util.UUIDToString(issue.WorkspaceID), cancelled)
	}
	return cancelled, nil
}
