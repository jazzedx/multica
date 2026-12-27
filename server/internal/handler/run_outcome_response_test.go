package handler

import (
	"encoding/json"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestTaskToResponseCarriesRunOutcome(t *testing.T) {
	outcome, _ := json.Marshal(map[string]any{
		"stop_reason":             "max_tokens",
		"resume_status":           "rejected",
		"resume_reason":           "resume_rejected",
		"last_turn_output_tokens": 8192,
	})
	task := db.AgentTaskQueue{
		Status:  "failed",
		Error:   pgtype.Text{String: "dsh stopped: the model hit its output length limit", Valid: true},
		Outcome: outcome,
	}
	resp := taskToResponse(task, "ws-1")
	if resp.StopReason != "max_tokens" {
		t.Fatalf("stop_reason = %q", resp.StopReason)
	}
	if resp.StopReasonClass != "output_limit" {
		t.Fatalf("stop_reason_class = %q, want output_limit", resp.StopReasonClass)
	}
	if resp.Outcome == nil || resp.Outcome.ResumeStatus != "rejected" {
		t.Fatalf("outcome = %#v", resp.Outcome)
	}
	if resp.Outcome.LastTurnOutputTokens == nil || *resp.Outcome.LastTurnOutputTokens != 8192 {
		t.Fatalf("last turn output tokens = %v", resp.Outcome.LastTurnOutputTokens)
	}
}

func TestTaskToResponseWithoutOutcome(t *testing.T) {
	resp := taskToResponse(db.AgentTaskQueue{Status: "completed"}, "ws-1")
	if resp.Outcome != nil || resp.StopReason != "" || resp.StopReasonClass != "" {
		t.Fatalf("missing outcome must stay absent: %#v", resp)
	}
}
