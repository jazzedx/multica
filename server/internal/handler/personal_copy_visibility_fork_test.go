package handler

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// copyWork is one issue worked on twice: once by a member's personal copy of a
// shared agent, once by an ordinary private agent of the same member.
type copyWork struct {
	author, owner, reader string // the shared agent's author, the copy's owner, an unrelated member
	source, copy, private string
	runtime               string
	project               string
}

const copyWorkInstructions = "private notes about the copy"

func newCopyWork(t *testing.T) copyWork {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	w := copyWork{author: createTestUserAndMember(t, "member"), owner: createTestUserAndMember(t, "member"), reader: createTestUserAndMember(t, "member")}
	w.source = dbfx.Agent(t, "Reviewer", "", testutil.Cols{
		"owner_id": w.author, "permission_mode": "public_to", "visibility": "workspace", "share_definition": true,
		"avatar_url": "https://example.test/reviewer.png",
	})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": w.source, "target_type": "workspace", "target_id": testWorkspaceID})
	w.runtime = dbfx.Runtime(t, "Personal computer", testutil.Cols{"owner_id": w.owner})
	w.copy = dbfx.Agent(t, "Reviewer · Alex", w.runtime, testutil.Cols{"owner_id": w.owner, "definition_source_id": w.source, "instructions": copyWorkInstructions})
	w.private = dbfx.Agent(t, "Private assistant", w.runtime, testutil.Cols{"owner_id": w.owner})
	w.project = newDeliveryProject(t, "Copy work", nil, "workspace")
	return w
}

func (w copyWork) issue(t *testing.T, title string, over testutil.Cols) string {
	t.Helper()
	cols := testutil.Cols{"project_id": w.project, "status": "in_progress", "requester_user_id": w.reader}
	for k, v := range over {
		cols[k] = v
	}
	return dbfx.Issue(t, title, cols)
}

func (w copyWork) run(t *testing.T, agent, issue, status string, over ...testutil.Cols) string {
	t.Helper()
	cols := testutil.Cols{"runtime_id": w.runtime, "issue_id": issue, "status": status, "originator_user_id": w.owner, "accountable_user_id": w.owner}
	switch status {
	case "completed", "failed":
		cols["started_at"], cols["completed_at"] = testutil.Raw("now() - interval '2 minutes'"), testutil.Raw("now() - interval '1 minute'")
	case "running":
		cols["started_at"] = testutil.Raw("now()")
	}
	return dbfx.Task(t, agent, append([]testutil.Cols{cols}, over...)...)
}

func TestPersonalCopyDirectory(t *testing.T) {
	w := newCopyWork(t)
	own := dbfx.Agent(t, "Reviewer · Bo", w.runtime, testutil.Cols{"owner_id": w.reader, "definition_source_id": w.source, "avatar_url": "https://example.test/bo.png"})
	archived := dbfx.Agent(t, "Reviewer · Cy", w.runtime, testutil.Cols{"owner_id": w.owner, "definition_source_id": w.source, "archived_at": testutil.Raw("now()")})
	guest := createTestUserAndMember(t, "guest")

	list := func(req *http.Request) (map[string]map[string]any, string) {
		t.Helper()
		resp := testutil.Call(t, testHandler.ListPersonalCopies, req).Want(http.StatusOK)
		var rows []map[string]any
		resp.JSON(&rows)
		byID := map[string]map[string]any{}
		for _, row := range rows {
			byID[row["id"].(string)] = row
		}
		return byID, resp.Text()
	}
	request := func(user string) *http.Request {
		return newRequestAs(user, http.MethodGet, "/api/agents/personal-copies", nil)
	}

	for name, viewer := range map[string]string{"author": w.author, "owner": w.owner, "reader": w.reader, "admin": testUserID} {
		rows, text := list(request(viewer))
		for id, want := range map[string][3]string{
			w.copy:   {"Reviewer · Alex", "https://example.test/reviewer.png", w.owner},
			own:      {"Reviewer · Bo", "https://example.test/bo.png", w.reader},
			archived: {"Reviewer · Cy", "https://example.test/reviewer.png", w.owner},
		} {
			row := rows[id]
			if row["name"] != want[0] || row["avatar_url"] != want[1] || row["owner_id"] != want[2] || row["definition_source_id"] != w.source {
				t.Errorf("%s: copy %s = %v, want %v", name, id, row, want)
			}
			if len(row) != 5 {
				t.Errorf("%s: a copy carries more than its identity: %v", name, row)
			}
		}
		if rows[w.private] != nil || rows[w.source] != nil {
			t.Errorf("%s: the directory lists an agent that is not a copy", name)
		}
		if strings.Contains(text, copyWorkInstructions) || strings.Contains(text, w.runtime) {
			t.Errorf("%s: the directory reveals configuration", name)
		}
	}

	if rows, _ := list(request(guest)); len(rows) != 0 {
		t.Errorf("a guest got %d copies", len(rows))
	}
	for _, source := range []string{"task_token", "mcp"} {
		machine := request(w.reader)
		machine.Header.Set("X-Actor-Source", source)
		if rows, _ := list(machine); len(rows) != 0 {
			t.Errorf("a %s credential got %d copies", source, len(rows))
		}
	}
	other := request(w.reader)
	other.Header.Set("X-Workspace-ID", createOtherTestWorkspace(t))
	if code := testutil.Call(t, testHandler.ListPersonalCopies, other).Code; code != http.StatusNotFound {
		t.Errorf("another workspace answered %d", code)
	}

	// Knowing the name opens neither the profile nor the agent list.
	get := withURLParam(newRequestAs(w.reader, http.MethodGet, "/api/agents/"+w.copy, nil), "id", w.copy)
	testutil.Call(t, testHandler.GetAgent, get).Want(http.StatusForbidden)
	var agents []AgentResponse
	testutil.Call(t, testHandler.ListAgents, newRequestAs(w.reader, http.MethodGet, "/api/agents", nil)).Want(http.StatusOK).JSON(&agents)
	if slices.ContainsFunc(agents, func(a AgentResponse) bool { return a.ID == w.copy }) {
		t.Error("the copy appeared in a colleague's agent list")
	}
}
