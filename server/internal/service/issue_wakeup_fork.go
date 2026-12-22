package service

import (
	"context"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// publishWithdrawnRuns tells clients about queued runs a wakeup change took
// back. Call it only after the withdrawal has committed. The rows are already
// cancelled, so a caller's disconnect or the dispatch deadline must not lose
// the event.
func (s *IssueWakeupService) publishWithdrawnRuns(ctx context.Context, tasks []db.AgentTaskQueue) {
	ctx = context.WithoutCancel(ctx)
	for _, task := range tasks {
		s.Tasks.broadcastTaskEvent(ctx, protocol.EventTaskCancelled, task)
	}
}
