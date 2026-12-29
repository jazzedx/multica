package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestIssueRunsHideForeignWorkDirs(t *testing.T) {
	w := newCopyWork(t)
	id := w.issue(t, "Paths", nil)
	paths := testutil.Cols{
		"work_dir": "/Users/alex/repo", "durable_work_dir": "/Users/alex/kept",
		"result": `{"output":"done","work_dir":"/Users/alex/repo","durable_work_dir":"/Users/alex/kept"}`,
	}
	// Started by somebody else on the owner's computer, and still running.
	run := w.run(t, w.copy, id, "running", paths, testutil.Cols{"originator_user_id": w.author, "accountable_user_id": w.author})

	reads := map[string]http.HandlerFunc{
		"/task-runs": testHandler.ListTasksByIssue, "/task-runs?view=timeline": testHandler.ListTasksByIssue,
		"/task-runs?active=true": testHandler.ListTasksByIssue, "/active-task": testHandler.GetActiveTaskForIssue,
	}
	for path, handle := range reads {
		for name, tc := range map[string]struct {
			user string
			sees bool
		}{"originator": {w.author, true}, "computer owner": {w.owner, true}, "reader": {w.reader, false}, "admin": {testUserID, false}} {
			resp := testutil.Call(t, handle, withURLParam(newRequestAs(tc.user, http.MethodGet, "/api/issues/"+id+path, nil), "id", id)).Want(http.StatusOK)
			text := resp.Text()
			if !strings.Contains(text, run) || !strings.Contains(text, `"relative_work_dir":"repo"`) {
				t.Errorf("%s %s: the run or its display path is missing: %s", path, name, text)
			}
			if got := strings.Contains(text, "/Users/alex"); got != tc.sees {
				t.Errorf("%s %s: absolute path shown = %v, want %v", path, name, got, tc.sees)
			}
		}
	}

	cancel := withURLParams(newRequestAs(w.reader, http.MethodPost, "/api/issues/"+id+"/tasks/"+run+"/cancel", nil), "id", id, "taskId", run)
	if text := testutil.Call(t, testHandler.CancelTask, cancel).Want(http.StatusOK).Text(); strings.Contains(text, "/Users/alex") {
		t.Errorf("stopping a run returns the path on its computer: %s", text)
	}
}

// The surfaces that list runs by agent, and the replies that hand a run back
// by its id, keep the same rule as the issue's own run list.
func TestAgentRunsHideForeignWorkDirs(t *testing.T) {
	w := newCopyWork(t)
	open := dbfx.Agent(t, "Open agent", w.runtime, testutil.Cols{"owner_id": w.author, "permission_mode": "public_to", "visibility": "workspace"})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": open, "target_type": "workspace", "target_id": testWorkspaceID})
	id := w.issue(t, "Agent paths", nil)
	started := func(user string) testutil.Cols {
		return testutil.Cols{
			"work_dir": "/Users/alex/repo", "durable_work_dir": "/Users/alex/kept",
			"result":             `{"output":"done","work_dir":"/Users/alex/repo","durable_work_dir":"/Users/alex/kept"}`,
			"originator_user_id": user, "accountable_user_id": user,
		}
	}
	// The middle run is the reader's own: the rows on both sides of it must
	// not take its answer.
	runs := []string{
		w.run(t, open, id, "running", started(w.author)),
		w.run(t, open, id, "running", started(w.reader)),
		w.run(t, open, id, "failed", started(w.author)),
	}
	copyRun := w.run(t, w.copy, id, "running", started(w.owner))

	agentTasks := func(agent string) http.HandlerFunc {
		return func(rw http.ResponseWriter, r *http.Request) {
			testHandler.ListAgentTasks(rw, withURLParam(r, "id", agent))
		}
	}
	reads := map[string]struct {
		handle http.HandlerFunc
		runs   []string
	}{
		"snapshot":              {testHandler.ListWorkspaceAgentTaskSnapshot, append([]string{copyRun}, runs...)},
		"open agent's run list": {agentTasks(open), runs},
		"copy's run list":       {agentTasks(w.copy), []string{copyRun}},
	}
	startedBy := map[string]string{runs[0]: w.author, runs[1]: w.reader, runs[2]: w.author, copyRun: w.owner}
	for path, read := range reads {
		for name, user := range map[string]string{"author": w.author, "computer owner": w.owner, "reader": w.reader, "admin": testUserID} {
			private := user == w.author || user == w.reader // no access to the copy itself
			if private && path == "copy's run list" {
				continue
			}
			var rows []AgentTaskResponse
			testutil.Call(t, read.handle, newRequestAs(user, http.MethodGet, "/api/runs", nil)).Want(http.StatusOK).JSON(&rows)
			byID := map[string]AgentTaskResponse{}
			for _, row := range rows {
				byID[row.ID] = row
			}
			for _, run := range read.runs {
				row, ok := byID[run]
				if !ok {
					t.Errorf("%s, %s: run %s is missing", path, name, run)
					continue
				}
				sees := user == w.owner || user == startedBy[run]
				if (row.WorkDir != "") != sees || (row.DurableWorkDir != "") != sees {
					t.Errorf("%s, %s: run %s = %q, %q; want the paths shown %v", path, name, run, row.WorkDir, row.DurableWorkDir, sees)
				}
				// History omits the result even for the owner. The workspace
				// snapshot carries it and must redact both repeated paths.
				if path == "snapshot" {
					result, _ := row.Result.(map[string]any)
					if (result["work_dir"] != nil) != sees || (result["durable_work_dir"] != nil) != sees {
						t.Errorf("%s, %s: run %s result = %v; want the paths shown %v", path, name, run, result, sees)
					}
				} else if row.Result != nil {
					t.Errorf("%s, %s: run %s unexpectedly included its result", path, name, run)
				}
				if redacted := private && run == copyRun; !redacted && row.RelativeWorkDir != "repo" {
					t.Errorf("%s, %s: display path = %q", path, name, row.RelativeWorkDir)
				}
			}
		}
	}

	stop := testutil.Call(t, testHandler.CancelTaskByUser, cancelTaskByUserRequest(t, testUserID, copyRun)).Want(http.StatusOK).Text()
	if strings.Contains(stop, "/Users/alex") {
		t.Errorf("stopping a run by its id returns the path on its computer: %s", stop)
	}

	// A queued retry already carries the directory of the run before it.
	target := createHandlerTestAgent(t, "Path reassign target", []byte("[]"))
	other := w.issue(t, "Reassign paths", testutil.Cols{"assignee_type": "agent", "assignee_id": open})
	dbfx.Cleanup(t, `DELETE FROM agent_task_queue WHERE issue_id = $1`, other)
	queued := w.run(t, open, other, "queued", started(w.author))
	resp := testutil.Call(t, testHandler.ReassignTaskByUser, withChatTestWorkspaceCtx(t, reassignTaskRequest(testUserID, queued, target))).Want(http.StatusOK)
	if text := resp.Text(); !strings.Contains(text, queued) || strings.Contains(text, "/Users/alex") {
		t.Errorf("reassigning a run returns the path on its computer: %s", text)
	}
}
