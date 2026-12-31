package runevidence

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

func TestTruncationAcrossStorageAndEvents(t *testing.T) {
	n := int64(30)
	o := &runoutcome.Outcome{StopReason: "max-tokens", StopReasonClass: "completed", LimitSource: "provider", RequestedSessionID: "private", ActualSessionID: "private", EffectiveMaxOutputTokens: &n, Measurements: runoutcome.Measurements{TurnID: "t-9"}, ParentRunID: "private", RuntimeID: "private"}
	report := Truncated(o, "draft\x00", "session", "work", "durable", "branch", "retired", true)
	report.FailureReason = taskfailure.ReasonAgentProviderNetwork.String()
	report = Failure(report)
	if report.BranchName != "branch" || report.RetiredSessionID != "retired" || !report.SessionRolloutMissing || report.FailureReason != taskfailure.ReasonAgentUnknown.String() {
		t.Fatalf("lost failure metadata %+v", report)
	}
	if got := string(PartialResult(report)); got != `{"output":"draft","partial":true}` {
		t.Fatalf("draft %s", got)
	}
	row := db.AgentTaskQueue{ID: id(1), RuntimeID: id(5), Status: "failed", Outcome: Encode(report.Outcome, "failed", report.Error, report.FailureReason)}
	got := ForRow(row, false)
	if !Limited(row) || got.RetryAllowed == nil || *got.RetryAllowed || got.ParentRunID != "" || got.RuntimeID == "" || got.TurnID != "t-9" {
		t.Fatalf("outcome %+v", got)
	}
	event := EventFields(row, got)
	b, _ := json.Marshal(event)
	if strings.Contains(string(b), "private") || strings.Contains(string(b), "draft") || event["effective_max_output_tokens"] != n || event["retry_allowed"] != false {
		t.Fatalf("unsafe event %s", b)
	}
	if !strings.Contains(CoordinatorPrompt(row), "incomplete") || !strings.Contains(CoordinatorComment(row, ""), "output limit") {
		t.Fatal("missing coordinator explanation")
	}
	if o.ActualSessionID != "private" || o.StopReasonClass != "completed" {
		t.Fatal("mutated untrusted input")
	}
}

func TestOriginalCancellationAndMissingFacts(t *testing.T) {
	if ForRow(db.AgentTaskQueue{}, false) != nil || Encode(nil, "completed", "", "") != nil {
		t.Fatal("invented a legacy outcome")
	}
	report := Failure(protocol.TaskFailRequest{FailureReason: "cancelled", Error: "cancelled", PartialOutput: "draft", Outcome: &runoutcome.Outcome{StopReason: "max_tokens"}})
	if report.Error != "cancelled" || PartialResult(report) != nil {
		t.Fatal("overrode cancellation")
	}
	row := db.AgentTaskQueue{Status: "cancelled", Outcome: Encode(report.Outcome, "failed", report.Error, report.FailureReason)}
	if Limited(row) || CoordinatorPrompt(row) != "" || ForRow(row, false).StopReasonClass != "cancelled" {
		t.Fatal("cancelled task sent a handoff")
	}
}

func id(n byte) pgtype.UUID { return pgtype.UUID{Bytes: [16]byte{n}, Valid: true} }

func TestVisibleRelationsAndHistoricalProjection(t *testing.T) {
	row := db.AgentTaskQueue{ID: id(1), IssueID: id(8), DelegatedFromTaskID: id(2), Outcome: []byte(`{"requested_session_id":"private","diagnostics":{"step":"environment","operation":"create_directory","version":"1.2","path":"/private","system_error":"permission denied private"}}`)}
	other := db.AgentTaskQueue{ID: id(2), IssueID: id(9)}
	o := ForRow(row, false)
	Visible([]db.AgentTaskQueue{row, other}, row.IssueID).Relate(o, row)
	if o.ParentRunID != "" || o.Diagnostics.Version != "" || o.Diagnostics.Operation != "" {
		t.Fatal("private relation or diagnostics leaked")
	}
	other.IssueID = row.IssueID
	Visible([]db.AgentTaskQueue{row, other}, row.IssueID).Relate(o, row)
	if o.RelationKind != "delegation" || o.ParentRunID == "" {
		t.Fatal("verified parent unavailable")
	}
	d := ForRow(row, true).Diagnostics
	if d.Operation != "create_directory" || d.Version != "1.2" || d.Path != "" || d.SystemErrorCode != "ACCESS_DENIED" {
		t.Fatalf("administrator diagnostics %+v", d)
	}
	legacy := map[string]any{"session_id": "private", "outcome": map[string]any{"actual_session_id": "private"}}
	b, _ := json.Marshal(Result(legacy, o))
	if strings.Contains(string(b), "private") {
		t.Fatal(string(b))
	}
}
