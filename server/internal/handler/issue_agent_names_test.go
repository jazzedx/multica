package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestIssueSharedCopyNames(t *testing.T) {
	sharer := createTestUserAndMember(t, "member")
	peer := createTestUserAndMember(t, "member")
	reader := createTestUserAndMember(t, "member")
	source := dbfx.Agent(t, "Reviewer", "", testutil.Cols{
		"owner_id": sharer, "permission_mode": "public_to", "visibility": "workspace", "share_definition": true,
	})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{
		"agent_id": source, "target_type": "workspace", "target_id": testWorkspaceID,
	})
	rt := dbfx.Runtime(t, "Personal computer", testutil.Cols{"owner_id": peer})
	const name = "Reviewer · Alex"
	copyID := dbfx.Agent(t, name, rt, testutil.Cols{"owner_id": peer, "definition_source_id": source})
	private := dbfx.Agent(t, "Private assistant", rt, testutil.Cols{"owner_id": peer})
	issue := dbfx.Issue(t, "Review", testutil.Cols{"creator_id": peer})
	for _, id := range []string{copyID, private} {
		dbfx.Task(t, id, testutil.Cols{"issue_id": issue, "runtime_id": rt, "status": "failed"})
		dbfx.Comment(t, issue, "Report", testutil.Cols{"author_type": "agent", "author_id": id})
	}

	// A display label on an issue does not grant directory or profile access.
	var agents []AgentResponse
	testutil.Call(t, testHandler.ListAgents, newRequestAs(sharer, "GET", "/api/agents", nil)).Want(200).JSON(&agents)
	for _, a := range agents {
		if a.ID == copyID {
			t.Fatal("the private copy appeared in the sharer's directory")
		}
	}
	req := newRequestAs(sharer, "GET", "/api/agents/"+copyID, nil)
	testutil.Call(t, testHandler.GetAgent, withURLParam(req, "id", copyID)).Want(http.StatusForbidden)

	check := func(viewer, want string) {
		t.Helper()
		request := func(path string) *http.Request {
			return withURLParam(newRequestAs(viewer, "GET", "/api/issues/"+issue+path, nil), "id", issue)
		}
		var entries []TimelineEntry
		testutil.Call(t, testHandler.ListTimeline, request("/timeline")).Want(200).JSON(&entries)
		if len(entries) != 2 {
			t.Fatalf("got %d entries, want 2", len(entries))
		}
		expected := map[string]string{copyID: want, private: ""}
		for _, e := range entries {
			if n, ok := expected[e.ActorID]; !ok || e.ActorName != n {
				t.Errorf("unexpected report identity %s: %q, want %q", e.ActorID, e.ActorName, n)
			}
		}
		for _, path := range []string{"/task-runs", "/task-runs?view=timeline"} {
			var runs []AgentTaskResponse
			testutil.Call(t, testHandler.ListTasksByIssue, request(path)).Want(200).JSON(&runs)
			if len(runs) != 2 {
				t.Fatalf("%s: got %d runs, want 2", path, len(runs))
			}
			for _, run := range runs {
				if n, ok := expected[run.AgentID]; !ok || run.AgentName != n {
					t.Errorf("%s: unexpected run identity %s: %q, want %q", path, run.AgentID, run.AgentName, n)
				}
			}
		}
	}
	check(sharer, name)
	check(reader, "")
	// A restricted run keeps its ID for accounting, even if a visible run
	// on the same page has the same agent.
	runs := []AgentTaskResponse{{AgentID: copyID}, {AgentID: copyID, Restricted: true}}
	testHandler.hydrateIssueAgentNames(req, parseUUID(testWorkspaceID), nil, runs)
	if runs[0].AgentName != name || runs[1].AgentName != "" {
		t.Fatal("only the visible run should receive the name")
	}
	runs[0].AgentName = ""
	testHandler.hydrateIssueAgentNames(req, parseUUID(createOtherTestWorkspace(t)), nil, runs)
	if runs[0].AgentName != "" {
		t.Fatal("a run in another workspace must not receive the name")
	}
	req.Header.Set("X-Actor-Source", "task_token")
	testHandler.hydrateIssueAgentNames(req, parseUUID(testWorkspaceID), nil, runs)
	if runs[0].AgentName != "" {
		t.Fatal("a task token must not inherit the sharer's identity")
	}
	req.Header.Del("X-Actor-Source")
	dbfx.Exec(t, "UPDATE member SET role = 'guest' WHERE user_id = $1 AND workspace_id = $2", sharer, testWorkspaceID)
	testHandler.hydrateIssueAgentNames(req, parseUUID(testWorkspaceID), nil, runs)
	if runs[0].AgentName != "" {
		t.Fatal("a previous sharer who became a guest must not receive the name")
	}
	dbfx.Exec(t, "UPDATE member SET role = 'member' WHERE user_id = $1 AND workspace_id = $2", sharer, testWorkspaceID)
	dbfx.Exec(t, "UPDATE agent SET share_definition = false WHERE id = $1", source)
	check(sharer, "")
}
