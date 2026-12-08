package handler

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestRelayClaimBoundToTaskDispatchSkew(t *testing.T) {
	run := poissonRun{Task: "task-1", Agent: "agent-1", Runtime: "runtime-1", Dispatch: 1796717041946654}
	task := db.AgentTaskQueue{
		ID:        parseUUID("01000000-0000-0000-0000-000000000001"),
		AgentID:   parseUUID("agent-1"),
		RuntimeID: parseUUID("runtime-1"),
		DispatchedAt: pgtype.Timestamptz{
			Valid: true,
			Time:  time.Unix(0, 1796717041946654*1000), // differs by rounding path but same micro
		},
	}
	if !relayClaimBoundToTask(task, run) {
		t.Fatal("expected binding to accept matching runtime and agent")
	}
	task.RuntimeID = parseUUID("other")
	if relayClaimBoundToTask(task, run) {
		t.Fatal("expected runtime mismatch to reject binding")
	}
}

func TestRelayBrokerPrincipalMatchesIgnoresDispatchSkew(t *testing.T) {
	claims := poissonRun{
		Task: "task-1", User: "user-1", Workspace: "ws-1", Agent: "agent-1",
		Issue: "issue-1", Runtime: "runtime-1", Dispatch: 1000,
	}
	live := claims
	live.Dispatch = 1001
	if !relayBrokerPrincipalMatches(claims, live) {
		t.Fatal("dispatch skew on the same task should still authorize")
	}
	live.User = "other"
	if relayBrokerPrincipalMatches(claims, live) {
		t.Fatal("user mismatch must reject")
	}
}