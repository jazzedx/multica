package handler

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// A plain member and an admin agree about a copy's work on an issue both can
// read, on every surface. An ordinary private agent's work stays hidden.
func TestPersonalCopyIssueWorkIsVisible(t *testing.T) {
	w := newCopyWork(t)

	t.Run("review", func(t *testing.T) {
		for agent, want := range map[string]bool{w.copy: true, w.private: false} {
			id := w.issue(t, "Review", testutil.Cols{"status": "in_review"})
			reply := dbfx.Comment(t, id, "Finished", testutil.Cols{"author_type": "agent", "author_id": agent})
			got := reviewPreview(t, w.reader, id)
			if (got.Reply != nil) != want || (want && got.Reply.ID != reply) {
				t.Errorf("reply shown to the reviewer = %+v, want shown %v", got.Reply, want)
			}
			if !want || got.Reply == nil {
				continue
			}
			issueReviewCall(t, w.reader, id, map[string]any{
				"decision": "approve", "status": "done", "expected_revision": got.Revision,
				"reply_id": reply, "reply_revision": got.Reply.Revision, "suppress_run": true,
			}).Want(http.StatusOK)
			if after := reviewPreview(t, w.reader, id); len(after.History) != 1 || after.History[0].ReplyID != reply {
				t.Errorf("recorded decision = %+v, want it to name the reply", after.History)
			}
		}
	})

	t.Run("workbench and delivery board", func(t *testing.T) {
		project := newDeliveryProject(t, "Copy failures", nil, "workspace")
		titles := map[string]string{"by copy": w.copy, "by private agent": w.private}
		for title, agent := range titles {
			w.run(t, agent, w.issue(t, title, testutil.Cols{"project_id": project}), "failed")
		}
		reasons := map[string]string{}
		for _, row := range loadWorkbench(t, w.reader, "scope=all&project_id="+project).Items {
			reasons[row.Title] = row.Reason
		}
		if reasons["by copy"] != "failed" || reasons["by private agent"] != "none" {
			t.Errorf("workbench reasons = %v", reasons)
		}
		if got := findDeliveryRow(t, listDeliveryPackagesAs(t, w.reader), project).Health.FailedIssues; got != 1 {
			t.Errorf("delivery board failed issues = %d, want the copy's one", got)
		}
	})

	t.Run("workload totals", func(t *testing.T) {
		project := newDeliveryProject(t, "Copy workload", nil, "workspace")
		id := w.issue(t, "Workload", testutil.Cols{"project_id": project})
		run := w.run(t, w.copy, id, "completed")
		dbfx.InsertNoID(t, "task_usage", testutil.Cols{"task_id": run, "provider": "claude", "model": "m", "input_tokens": 500}, "task_id = $1", run)
		w.run(t, w.private, id, "completed")
		totals := func(user string) (int64, int64) {
			var got DashboardWorkloadResponse
			testutil.Call(t, testHandler.GetDashboardWorkload, newRequestAs(user, http.MethodGet, "/api/dashboard/workload?days=7&tz=UTC&project_id="+project, nil)).
				Want(http.StatusOK).JSON(&got)
			return int64(got.Totals.Runs), int64(got.Totals.Tokens)
		}
		for name, viewer := range map[string]string{"reader": w.reader, "author": w.author} {
			if runs, tokens := totals(viewer); runs != 1 || tokens != 500 {
				t.Errorf("%s: runs=%d tokens=%d, want the copy's 1 and 500", name, runs, tokens)
			}
		}
		if runs, tokens := totals(testUserID); runs != 2 || tokens != 500 {
			t.Errorf("admin: runs=%d tokens=%d", runs, tokens)
		}
	})

	t.Run("idle filter", func(t *testing.T) {
		project := newDeliveryProject(t, "Copy idle", nil, "workspace")
		busy := w.issue(t, "busy", testutil.Cols{"project_id": project})
		w.run(t, w.copy, busy, "running")
		hidden := w.issue(t, "private", testutil.Cols{"project_id": project})
		w.run(t, w.private, hidden, "running")
		req := idleTableRowsRequest(project, nil)
		req.Header.Set("X-User-ID", w.reader)
		if got := idleTableIDs(t, req); !slices.Equal(got, []string{hidden}) {
			t.Errorf("idle rows = %v, want only the private agent's issue %s", got, hidden)
		}
	})

	t.Run("working agents facet", func(t *testing.T) {
		project := newDeliveryProject(t, "Copy working", nil, "workspace")
		id := w.issue(t, "busy", testutil.Cols{"project_id": project})
		w.run(t, w.copy, id, "running")
		w.run(t, w.private, id, "running")
		// Work the reader cannot see adds nothing to the copy's count.
		w.run(t, w.copy, w.issue(t, "secret", testutil.Cols{"project_id": newDeliveryProject(t, "Secret", nil, "private")}), "running")
		dbfx.Task(t, w.copy, testutil.Cols{"runtime_id": w.runtime, "status": "running"})
		guest := createTestUserAndMember(t, "guest")
		dbfx.InsertNoID(t, "project_member", testutil.Cols{"workspace_id": testWorkspaceID, "project_id": project, "user_id": guest}, "project_id = $1 AND user_id = $2", project, guest)
		for name, tc := range map[string]struct {
			user  string
			scope map[string]any
			want  int64
		}{
			"reader in the project": {w.reader, map[string]any{"kind": "project", "project_id": project}, 1},
			"reader everywhere":     {w.reader, map[string]any{"kind": "workspace"}, 1},
			"guest":                 {guest, map[string]any{"kind": "project", "project_id": project}, 0},
		} {
			req := workingAgentsFacetRequest(tc.scope, nil)
			req.Header.Set("X-User-ID", tc.user)
			counts := workingAgentsFacetCounts(t, req)
			if counts[w.copy] != tc.want || counts[w.private] != 0 {
				t.Errorf("%s: working agents = %v, want the copy %d times and no private agent", name, counts, tc.want)
			}
		}
	})
}

func TestPersonalCopyRunsOnCollaborationBoards(t *testing.T) {
	w := newCopyWork(t)
	id := w.issue(t, "Board", nil)
	first := w.run(t, w.copy, id, "completed")
	comment := dbfx.Comment(t, id, "over to you", testutil.Cols{"author_type": "agent", "author_id": w.copy, "source_task_id": first})
	second := w.run(t, w.copy, id, "running", testutil.Cols{"trigger_comment_id": comment})
	private := w.run(t, w.private, id, "running")
	// Runs without an issue tell how much a member uses their copy.
	dbfx.Task(t, w.copy, testutil.Cols{"runtime_id": w.runtime, "status": "running"})
	secretProject := newDeliveryProject(t, "Secret", nil, "private")
	secret := w.run(t, w.copy, w.issue(t, "Secret", testutil.Cols{"project_id": secretProject}), "running")

	var got CollaborationResponse
	collaborationAsForTest(t, w.reader, "").Want(http.StatusOK).JSON(&got)
	for _, run := range []string{first, second} {
		if row, ok := collaborationRunByID(got, run); !ok || row.AgentID != w.copy || row.IssueID != id || row.Restricted {
			t.Errorf("run %s of the copy = %+v (present %v)", run, row, ok)
		}
	}
	row, _ := collaborationRunByID(got, second)
	if len(row.Sources) != 1 || row.Sources[0].AgentID != w.copy || row.TriggerAuthorID == nil || *row.TriggerAuthorID != w.copy {
		t.Errorf("the copy is not named as the upstream: %+v", row)
	}
	if _, ok := collaborationRunByID(got, private); ok {
		t.Error("a private agent's run is shown")
	}
	if _, ok := collaborationRunByID(got, secret); ok {
		t.Error("the copy's run on an issue the reader cannot see is shown")
	}
	for _, row := range got.Unattached {
		if row.AgentID == w.copy {
			t.Errorf("runs outside an issue are counted for a colleague: %+v", row)
		}
	}
}

// A copy's runs in a project the reader cannot see take no place under the
// board's run limit.
func TestPersonalCopyRunsInHiddenProjectsDoNotUseTheBoardLimit(t *testing.T) {
	w := newCopyWork(t)
	squad := dbfx.Squad(t, "Copy limit squad", w.source)
	inSquad := testutil.Cols{"usage_squad_id": squad}
	old := testutil.Cols{"created_at": testutil.Raw("now() - interval '3 hours'")}
	want := w.run(t, w.copy, w.issue(t, "Readable", nil), "completed", inSquad, old)
	secret := w.issue(t, "Secret", testutil.Cols{"project_id": newDeliveryProject(t, "Secret", nil, "private")})
	for range 3 {
		w.run(t, w.copy, secret, "running", inSquad)
	}
	defer func(limit int) { collaborationRunLimit = limit }(collaborationRunLimit)
	collaborationRunLimit = 2

	var got CollaborationResponse
	collaborationAsForTest(t, w.reader, "?squad_id="+squad).Want(http.StatusOK).JSON(&got)
	if _, ok := collaborationRunByID(got, want); !ok || len(got.Runs) != 1 || got.Truncated {
		t.Errorf("runs = %+v, cut %v; want the readable run alone, uncut", got.Runs, got.Truncated)
	}
	// The copy's owner reads its runs there as restricted ones, within the limit.
	var own CollaborationResponse
	collaborationAsForTest(t, w.owner, "?squad_id="+squad).Want(http.StatusOK).JSON(&own)
	if len(own.Runs) != 2 || !own.Truncated || !own.Runs[0].Restricted {
		t.Errorf("owner's runs = %+v, cut %v; want two restricted ones, cut", own.Runs, own.Truncated)
	}
}

func TestPersonalCopyRunsInAgentSnapshot(t *testing.T) {
	w := newCopyWork(t)
	id := w.issue(t, "Live", nil)
	private := testutil.Cols{
		"work_dir": "/Users/alex/secret", "durable_work_dir": "/Users/alex/kept", "handoff_note": "handoff secret",
		"trigger_summary": "summary secret", "error": "error secret", "result": `{"output":"result secret"}`,
	}
	live := w.run(t, w.copy, id, "running", private)
	finished := w.run(t, w.copy, id, "failed", private)
	other := w.run(t, w.private, id, "running", private)
	chat := dbfx.Task(t, w.copy, testutil.Cols{"runtime_id": w.runtime, "status": "running"})
	secret := w.run(t, w.copy, w.issue(t, "Secret", testutil.Cols{"project_id": newDeliveryProject(t, "Secret", nil, "private")}), "running")

	snapshot := func(user string) (map[string]AgentTaskResponse, string) {
		t.Helper()
		var rows []AgentTaskResponse
		resp := testutil.Call(t, testHandler.ListWorkspaceAgentTaskSnapshot, newRequestAs(user, http.MethodGet, "/api/agent-task-snapshot", nil)).Want(http.StatusOK)
		resp.JSON(&rows)
		byID := map[string]AgentTaskResponse{}
		for _, row := range rows {
			byID[row.ID] = row
		}
		return byID, resp.Text()
	}
	rows, text := snapshot(w.reader)
	row, ok := rows[live]
	if !ok || row.Restricted || row.AgentID != w.copy || row.IssueID != id || row.Status != "running" || row.StartedAt == nil || row.IssueTitle != "Live" {
		t.Errorf("the copy's running work = %+v (present %v)", row, ok)
	}
	for what, run := range map[string]string{"finished run": finished, "private agent's run": other, "run without an issue": chat, "run on a hidden issue": secret} {
		if _, ok := rows[run]; ok {
			t.Errorf("the snapshot shows a colleague the %s", what)
		}
	}
	for _, leak := range []string{"/Users/alex", "handoff secret", "summary secret", "error secret", "result secret"} {
		if strings.Contains(text, leak) {
			t.Errorf("the snapshot reveals %q", leak)
		}
	}
	if own, _ := snapshot(w.owner); own[live].WorkDir != "/Users/alex/secret" {
		t.Errorf("the owner lost their own run's details: %+v", own[live])
	}
	guest := createTestUserAndMember(t, "guest")
	if rows, _ := snapshot(guest); rows[live].ID != "" {
		t.Error("a guest sees a colleague's copy at work")
	}
}
