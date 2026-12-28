package handler

import (
	"testing"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestBuildUsageByPerson(t *testing.T) {
	usage := []db.ListDashboardUsageByPersonRow{
		{
			UserID: "u-1", UserName: "Alice", Provider: "anthropic", Model: "claude-opus-5-5",
			InputTokens: 100, OutputTokens: 10, CacheReadTokens: 5, CacheWriteTokens: 2,
			CostUsdTicks: 700, UncostedInputTokens: 100,
		},
		{
			UserID: "u-1", UserName: "Alice", Provider: "anthropic", Model: "glm-5.3-flash",
			InputTokens: 40, OutputTokens: 0,
		},
		{
			UserID: "", UserName: "", Provider: "anthropic", Model: "claude-opus-5-5",
			InputTokens: 25,
		},
	}
	runtime := []db.ListDashboardRunTimeByPersonRow{
		{UserID: "u-1", UserName: "Alice", TotalSeconds: 120, TaskCount: 3, MeteredTaskCount: 2, FailedCount: 1, CancelledCount: 0},
		{UserID: "u-2", UserName: "Bob", TotalSeconds: 30, TaskCount: 1, MeteredTaskCount: 0, FailedCount: 0, CancelledCount: 1},
	}

	got := buildUsageByPerson(usage, runtime)
	if len(got) != 3 {
		t.Fatalf("rows = %d, want 3 (Alice, Bob, unattributed): %+v", len(got), got)
	}
	if got[0].UserID != "" || got[1].UserID != "u-1" || got[2].UserID != "u-2" {
		t.Fatalf("rows are not ordered by user id: %+v", got)
	}
	unattributed := got[0]
	if unattributed.UserName != "" || len(unattributed.Models) != 1 || unattributed.Models[0].InputTokens != 25 {
		t.Errorf("unattributed = %+v, want one model with 25 input tokens", unattributed)
	}
	alice := got[1]
	if alice.UserName != "Alice" || len(alice.Models) != 2 {
		t.Fatalf("alice = %+v, want two model rows", alice)
	}
	if alice.TotalSeconds != 120 || alice.TaskCount != 3 || alice.MeteredTaskCount != 2 || alice.FailedCount != 1 {
		t.Errorf("alice runtime = %+v, want 120s over 3 runs (2 metered, 1 failed)", alice)
	}
	opus := alice.Models[0]
	if opus.Provider != "anthropic" || opus.Model != "claude-opus-5-5" ||
		opus.InputTokens != 100 || opus.OutputTokens != 10 || opus.CacheReadTokens != 5 || opus.CacheWriteTokens != 2 ||
		opus.CostUSDTicks != 700 || opus.UncostedInputTokens != 100 {
		t.Errorf("alice opus = %+v, want the summed usage row", opus)
	}
	bob := got[2]
	if bob.UserName != "Bob" || len(bob.Models) != 0 || bob.TaskCount != 1 || bob.CancelledCount != 1 {
		t.Errorf("bob = %+v, want a run-time-only row with 1 cancelled run", bob)
	}
}
