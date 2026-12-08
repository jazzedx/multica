package handler

import (
	"log/slog"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func taskClaimDispatchMicro(task db.AgentTaskQueue) (micro int64, ok bool) {
	if !task.DispatchedAt.Valid {
		return 0, false
	}
	return task.DispatchedAt.Time.UnixMicro(), true
}

// relayClaimBoundToTask checks the live relay task binding from the database
// against the claimed row. Dispatch generation is taken from the database
// (relayMCPTask / poissonIssueRun); the in-memory claim snapshot may lag or
// round differently than PostgreSQL's (extract(epoch)*1e6)::bigint.
func relayClaimBoundToTask(task db.AgentTaskQueue, run poissonRun) bool {
	if run.Task == "" || run.Runtime != uuidToString(task.RuntimeID) || run.Agent != uuidToString(task.AgentID) {
		return false
	}
	if claimMicro, has := taskClaimDispatchMicro(task); has && claimMicro != run.Dispatch {
		slog.Warn("daemon claim: relay binding dispatch skew; trusting database generation",
			"task_id", uuidToString(task.ID),
			"claim_micro", claimMicro,
			"db_micro", run.Dispatch,
		)
	}
	return true
}