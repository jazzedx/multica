package service

import (
	"slices"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// Withdrawing a queued wakeup run must reach clients, whether the rule was
// replaced or the scheduler found that it may no longer run.
func TestIssueWakeupWithdrawnRunIsBroadcast(t *testing.T) {
	for _, path := range []string{"replace the rule", "scheduler disables the rule"} {
		t.Run(path, func(t *testing.T) {
			f, s, issue, agent := wakeFixture(t)
			in := WakeupInput{AgentID: agent, Kind: "event", Mode: "continuous", EventTypes: []string{"comment.created"}, Instruction: "read state"}
			w := wakeCreate(t, f, s, issue, in)
			f.Comment(t, util.UUIDToString(issue), "source")
			wakeDispatch(t, s, w)
			queued, err := f.q.FindPendingWakeupTask(t.Context(), util.UUIDToString(w.ID))
			if err != nil {
				t.Fatal(err)
			}
			id := util.UUIDToString(queued.ID)
			var cancelled []string
			s.Tasks.Bus.Subscribe(protocol.EventTaskCancelled, func(e events.Event) {
				// Committed first: another connection already sees the final status.
				if f.Count(t, "SELECT count(*) FROM agent_task_queue WHERE id=$1 AND status='cancelled'", e.TaskID) != 1 {
					t.Errorf("run %s was announced before its cancellation committed", e.TaskID)
				}
				cancelled = append(cancelled, e.TaskID)
			})
			if path == "replace the rule" {
				if _, err := s.Save(t.Context(), issue, parseTestUUID(t, f.UserID), pgtype.UUID{}, w.ID, in); err != nil {
					t.Fatal(err)
				}
			} else {
				// Close the issue behind the service's back, as a writer that
				// does not stop wakeups itself would.
				f.Exec(t, "UPDATE issue SET status='done' WHERE id=$1", issue)
				wakeDispatch(t, s, w)
			}
			if !slices.Equal(cancelled, []string{id}) {
				t.Fatalf("task:cancelled events = %v, want [%s]", cancelled, id)
			}
		})
	}
}
