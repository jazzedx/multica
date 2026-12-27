package service

import (
	"encoding/json"
	"testing"

	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

func TestCompleteTaskOutcomeBytes(t *testing.T) {
	if got := completeTaskOutcomeBytes(nil); got != nil {
		t.Fatalf("nil result must yield nil outcome, got %s", got)
	}
	if got := completeTaskOutcomeBytes([]byte(`{"output":"hi"}`)); got != nil {
		t.Fatalf("payload without outcome must yield nil, got %s", got)
	}
	payload := []byte(`{"output":"hi","outcome":{"stop_reason":"end_turn","resume_status":"resumed"}}`)
	got := completeTaskOutcomeBytes(payload)
	if got == nil {
		t.Fatal("expected an outcome")
	}
	var decoded runoutcome.Outcome
	if err := json.Unmarshal(got, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.StopReasonClass != runoutcome.ClassCompleted {
		t.Fatalf("class = %q, want completed", decoded.StopReasonClass)
	}
	if decoded.ResumeStatus != runoutcome.ResumeResumed {
		t.Fatalf("resume status = %q", decoded.ResumeStatus)
	}
}

func TestFailTaskOutcomeBytes(t *testing.T) {
	if got := failTaskOutcomeBytes(protocol.TaskFailRequest{Error: "x"}, "x"); got != nil {
		t.Fatalf("no outcome must yield nil, got %s", got)
	}
	report := protocol.TaskFailRequest{
		Error: "dsh stopped: the model hit its output length limit",
		Outcome: &runoutcome.Outcome{
			StopReason:   "max_tokens",
			ResumeStatus: runoutcome.ResumeRejected,
			ResumeReason: "resume_rejected",
		},
	}
	got := failTaskOutcomeBytes(report, report.Error)
	var decoded runoutcome.Outcome
	if err := json.Unmarshal(got, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.StopReasonClass != runoutcome.ClassOutputLimit {
		t.Fatalf("class = %q, want output_limit", decoded.StopReasonClass)
	}
	// The caller's struct must not be mutated.
	if report.Outcome.StopReasonClass != "" {
		t.Fatalf("input outcome mutated: %#v", report.Outcome)
	}

	cancelled := protocol.TaskFailRequest{
		FailureReason: "cancelled",
		Outcome:       &runoutcome.Outcome{},
	}
	got = failTaskOutcomeBytes(cancelled, "")
	if err := json.Unmarshal(got, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.StopReasonClass != runoutcome.ClassCancelled {
		t.Fatalf("cancelled class = %q, want cancelled", decoded.StopReasonClass)
	}
}
