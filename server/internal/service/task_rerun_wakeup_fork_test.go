package service

import (
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestRerunOfWakeupRunKeepsInstruction(t *testing.T) {
	f, s, issue, agent := wakeFixture(t)
	owner := parseTestUUID(t, f.UserID)
	w := wakeCreate(t, f, s, issue, WakeupInput{AgentID: agent, Kind: "event", Mode: "continuous", EventTypes: []string{"comment.created"}, Instruction: "Compare the two release notes"})
	comment := f.Comment(t, util.UUIDToString(issue), "source")
	wakeDispatch(t, s, w)
	source, err := f.q.FindPendingWakeupTask(t.Context(), util.UUIDToString(w.ID))
	if err != nil {
		t.Fatal(err)
	}
	fail := func(id pgtype.UUID) {
		t.Helper()
		f.Exec(t, "UPDATE agent_task_queue SET status='failed', completed_at=now() WHERE id=$1", id)
	}
	rerun := func(id pgtype.UUID) db.AgentTaskQueue {
		t.Helper()
		task, err := s.Tasks.RerunIssue(t.Context(), issue, id, pgtype.UUID{}, owner, false, nil)
		if err != nil {
			t.Fatal(err)
		}
		return *task
	}
	check := func(name string, task db.AgentTaskQueue) {
		t.Helper()
		note := task.HandoffNote.String
		if !strings.Contains(note, "Compare the two release notes") || !strings.Contains(note, comment) {
			t.Fatalf("%s lost the wakeup instruction or facts: %q", name, note)
		}
		if strings.Contains(string(task.Context), "wakeup_id") {
			t.Fatalf("%s belongs to the wakeup: %s", name, task.Context)
		}
	}
	fail(source.ID)
	first := rerun(source.ID)
	check("rerun", first)

	// An automatic retry of the rerun keeps the note too.
	fail(first.ID)
	retry, err := f.q.CreateRetryTask(t.Context(), db.CreateRetryTaskParams{ID: first.ID})
	if err != nil {
		t.Fatal(err)
	}
	check("automatic retry of the rerun", retry)
	fail(retry.ID)
	second := rerun(retry.ID)
	check("rerun of the rerun", second)

	// The run belongs to the member who retried: stopping the rule leaves it.
	if _, err := s.Disable(t.Context(), issue, w.ID, owner); err != nil {
		t.Fatal(err)
	}
	if n := f.Count(t, "SELECT count(*) FROM agent_task_queue WHERE id=$1 AND status='queued'", second.ID); n != 1 {
		t.Fatal("stopping the wakeup cancelled the member's rerun")
	}
}

func TestRerunOfOrdinaryRunHasNoNote(t *testing.T) {
	f, s, issue, agent := wakeFixture(t)
	source := f.Task(t, agent, map[string]any{"issue_id": issue, "runtime_id": f.Runtime(t, "ordinary"), "status": "failed", "handoff_note": "retired assignment note"})
	task, err := s.Tasks.RerunIssue(t.Context(), issue, parseTestUUID(t, source), pgtype.UUID{}, parseTestUUID(t, f.UserID), false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if task.HandoffNote.Valid {
		t.Fatalf("ordinary rerun carries a note: %q", task.HandoffNote.String)
	}
}

// A scheduled check offers a check-in only its own run may use. The rerun must
// not repeat that offer.
func TestRerunWakeupNoteDropsCheckinOffer(t *testing.T) {
	w := db.IssueWakeup{Kind: "every", Instruction: "Check the build", ID: util.MustParseUUID("11111111-1111-4111-8111-111111111111")}
	note, evidence := mergeWakeupEvidence(w, db.AgentTaskQueue{}, []db.IssueWakeupReceipt{{EventType: "time.due", Payload: []byte(`{"planned_at":"earlier"}`)}})
	source := db.AgentTaskQueue{
		HandoffNote: pgtype.Text{String: note, Valid: true},
		Context:     []byte(`{"wakeup_id":"` + util.UUIDToString(w.ID) + `","wakeup_evidence":` + string(evidence) + `}`),
	}
	got, ok := renderRerunWakeupNote(source)
	if !ok || !strings.Contains(got, "Check the build") || !strings.Contains(got, "earlier") {
		t.Fatalf("rerun note = %q, %v", got, ok)
	}
	if !strings.Contains(note, "This is a scheduled check") || strings.Contains(got, "This is a scheduled check") {
		t.Fatalf("rerun repeats the check-in offer: %q", got)
	}
}
