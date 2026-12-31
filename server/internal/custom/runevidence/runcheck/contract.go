// Package runcheck drives production handlers through their existing test
// fixtures. It is imported only by test adapters.
package runcheck

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

// Timeline checks the two independent SQL projections, the old complete
// endpoint's failure reroute and an idempotent duplicate terminal callback.
func Timeline[T any](t *testing.T, issue, normal, capped string, complete func(*testing.T, string, map[string]any) *httptest.ResponseRecorder, list func(*testing.T, string, string) []T) {
	t.Helper()
	for id, reason := range map[string]string{normal: "end_turn", capped: "max-tokens"} {
		body := map[string]any{"output": "visible draft", "outcome": map[string]any{"stop_reason": reason, "stop_reason_class": "completed", "turn_id": "t-3", "requested_session_id": "hidden-session", "effective_max_output_tokens": 30}}
		for range 2 {
			if w := complete(t, id, body); w.Code != http.StatusOK {
				t.Fatalf("report %s returned %d", reason, w.Code)
			}
		}
	}
	for _, query := range []string{"", "view=timeline"} {
		encoded, err := json.Marshal(list(t, issue, query))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(encoded), "hidden-session") {
			t.Fatal("session handle disclosed")
		}
		var rows []struct {
			ID      string              `json:"id"`
			Class   string              `json:"stop_reason_class"`
			Outcome *runoutcome.Outcome `json:"outcome"`
			Status  string              `json:"status"`
			Result  struct {
				Output  string `json:"output"`
				Partial bool   `json:"partial"`
			} `json:"result"`
		}
		if err := json.Unmarshal(encoded, &rows); err != nil {
			t.Fatal(err)
		}
		if len(rows) != 2 {
			t.Fatalf("%q got %d rows", query, len(rows))
		}
		for _, r := range rows {
			if r.Outcome == nil || r.Outcome.TurnID != "t-3" || r.Outcome.EffectiveMaxOutputTokens == nil || *r.Outcome.EffectiveMaxOutputTokens != 30 || string(r.Outcome.StopReasonClass) != r.Class {
				t.Fatalf("projection %q lost outcome %+v", query, r)
			}
			switch r.ID {
			case normal:
				if r.Status != "completed" || r.Class != "completed" {
					t.Fatal("normal run lost completion")
				}
			case capped:
				if r.Status != "failed" || r.Class != "output_limit" {
					t.Fatal("truncated run marked complete")
				}
				if query == "" && (!r.Result.Partial || r.Result.Output != "visible draft") {
					t.Fatal("visible draft not retained")
				}
			default:
				t.Fatal("unexpected run")
			}
			if query != "" && r.Result.Output != "" {
				t.Fatal("timeline projection included full output")
			}
		}
	}
}

// Signal counts only rows tied to this isolated incoming worker task.
func Signal(t *testing.T, q db.DBTX, issue, child string, newTask func() pgtype.UUID, fail func(context.Context, pgtype.UUID, protocol.TaskFailRequest) (*db.AgentTaskQueue, bool, error)) {
	t.Helper()
	for _, tc := range []struct {
		status string
		want   int
	}{{"in_progress", 1}, {"cancelled", 0}, {"in_review", 0}} {
		id := newTask()
		if _, err := q.Exec(t.Context(), "UPDATE issue SET status=CASE WHEN id=$1 THEN $3 ELSE 'in_progress' END WHERE id IN ($1,$2)", issue, child, tc.status); err != nil {
			t.Fatal(err)
		}
		report := protocol.TaskFailRequest{FailureReason: "agent_error.provider_network", BranchName: "draft-branch", Outcome: &runoutcome.Outcome{StopReason: "max_tokens"}}
		for i := range 2 {
			row, changed, err := fail(t.Context(), id, report)
			if err != nil || (changed != (i == 0)) || row.BranchName.String != "draft-branch" {
				t.Fatalf("terminal callback %d transition=%v err=%v", i, changed, err)
			}
		}
		var comments, retries, signals int
		err := q.QueryRow(t.Context(), `SELECT
          (SELECT count(*) FROM comment WHERE source_task_id=$1),
          (SELECT count(*) FROM agent_task_queue WHERE parent_task_id=$1),
          (SELECT count(*) FROM agent_task_queue WHERE trigger_evidence_kind='delegated_failure' AND trigger_evidence_ref_id=$1)`, id).Scan(&comments, &retries, &signals)
		if err != nil {
			t.Fatal(err)
		}
		if retries != 0 || signals != tc.want || comments != tc.want {
			t.Fatalf("source=%s comments=%d retries=%d signals=%d", tc.status, comments, retries, signals)
		}
	}
}
