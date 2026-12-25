package handler

import (
	"maps"
	"net/http"
	"reflect"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// The header chip counts agents through the working_agents facet and opens a
// list built from the working-agents endpoint. Both name the same copies, and
// the endpoint names only issues the caller can see.
func TestSharedAgentWorkingAgentsMatchFacet(t *testing.T) {
	w := newCopyWork(t)
	hiddenOnly := dbfx.Agent(t, "Reviewer · Bo", w.runtime, testutil.Cols{"owner_id": w.owner, "definition_source_id": w.source})
	readableOnly := dbfx.Agent(t, "Reviewer · Cy", w.runtime, testutil.Cols{"owner_id": w.owner, "definition_source_id": w.source})
	secretProject := newDeliveryProject(t, "Secret", nil, "private")
	secret := w.issue(t, "secret", testutil.Cols{"project_id": secretProject})
	busy := w.issue(t, "busy", nil)
	w.run(t, w.copy, busy, "running")
	w.run(t, w.copy, busy, "running")
	w.run(t, w.copy, secret, "running")
	w.run(t, hiddenOnly, secret, "running")
	w.run(t, readableOnly, busy, "running")
	w.run(t, w.private, busy, "running")
	dbfx.Task(t, w.copy, testutil.Cols{"runtime_id": w.runtime, "status": "running"}) // no issue
	guest := createTestUserAndMember(t, "guest")
	dbfx.InsertNoID(t, "project_member", testutil.Cols{"workspace_id": testWorkspaceID, "project_id": w.project, "user_id": guest}, "project_id = $1 AND user_id = $2", w.project, guest)

	ours := map[string]bool{w.copy: true, hiddenOnly: true, readableOnly: true, w.private: true}
	listed := func(t *testing.T, user, query string) (map[string]int64, map[string][]string) {
		t.Helper()
		var rows []WorkspaceWorkingAgent
		testutil.Call(t, testHandler.ListWorkspaceWorkingAgents, newRequestAs(user, http.MethodGet, "/api/working-agents"+query, nil)).Want(http.StatusOK).JSON(&rows)
		counts, issues := map[string]int64{}, map[string][]string{}
		for _, row := range rows {
			if ours[row.ID] {
				counts[row.ID], issues[row.ID] = int64(row.RunningTaskCount), row.IssueIDs
			}
		}
		return counts, issues
	}
	facet := func(t *testing.T, user string, scope map[string]any) map[string]int64 {
		t.Helper()
		req := workingAgentsFacetRequest(scope, nil)
		req.Header.Set("X-User-ID", user)
		counts := workingAgentsFacetCounts(t, req)
		maps.DeleteFunc(counts, func(id string, _ int64) bool { return !ours[id] })
		return counts
	}

	visible := map[string]int64{w.copy: 2, readableOnly: 1}
	for _, tc := range []struct {
		name, user, query string
		scope             map[string]any
		want              map[string]int64
	}{
		{"member, workspace", w.reader, "?type=issue", map[string]any{"kind": "workspace"}, visible},
		{"member, project", w.reader, "?type=issue&project=" + w.project, map[string]any{"kind": "project", "project_id": w.project}, visible},
		{"member, my issues", w.reader, "?type=issue&scope=mine&relation=created", map[string]any{"kind": "my", "relation": "created"}, visible},
		{"guest", guest, "?type=issue&project=" + w.project, map[string]any{"kind": "project", "project_id": w.project}, map[string]int64{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			counts, issues := listed(t, tc.user, tc.query)
			if fromFacet := facet(t, tc.user, tc.scope); !maps.Equal(counts, tc.want) || !maps.Equal(fromFacet, tc.want) {
				t.Errorf("endpoint = %v, facet = %v, want both %v", counts, fromFacet, tc.want)
			}
			for id, got := range issues {
				if !reflect.DeepEqual(got, []string{busy}) {
					t.Errorf("issues of %s = %v, want only %s", id, got, busy)
				}
			}
		})
	}
	t.Run("hidden project", func(t *testing.T) {
		if counts, _ := listed(t, w.reader, "?type=issue&project="+secretProject); len(counts) != 0 {
			t.Errorf("endpoint = %v, want nothing", counts)
		}
	})
	// How much a member uses their copy outside issues stays private.
	for _, query := range []string{"", "?type=chat", "?type=autopilot"} {
		if counts, _ := listed(t, w.reader, query); len(counts) != 0 {
			t.Errorf("%q lists a colleague's copies: %v", query, counts)
		}
	}
}

// An archived quick action may point at a shared agent, but not at nothing.
func TestSharedAgentArchivedQuickActionTarget(t *testing.T) {
	m := newSharedAgentMatrix(t)
	const missing = "00000000-0000-0000-0000-00000000dead"
	elsewhere := dbfx.Agent(t, "Elsewhere", "", testutil.Cols{"workspace_id": createOtherTestWorkspace(t), "owner_id": testUserID})
	ordinary := dbfx.Agent(t, "Ordinary", "")
	for _, tc := range []struct {
		name, from string
		change     map[string]any
		want       int
	}{
		{"missing agent", "archived", map[string]any{"assignee_type": "agent", "assignee_id": missing}, http.StatusBadRequest},
		{"agent of another workspace", "archived", map[string]any{"assignee_type": "agent", "assignee_id": elsewhere}, http.StatusBadRequest},
		{"missing squad while archiving", "active", map[string]any{"assignee_type": "squad", "assignee_id": missing, "status": "archived"}, http.StatusBadRequest},
		{"shared agent", "archived", map[string]any{"assignee_type": "agent", "assignee_id": m.source}, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			id := dbfx.Insert(t, "quick_action", testutil.Cols{"workspace_id": testWorkspaceID, "name": "Old " + workflowTestSuffix(), "prompt": "go",
				"visibility": "public", "status": tc.from, "assignee_type": "agent", "assignee_id": ordinary, "created_by_type": "member", "created_by_id": testUserID})
			reply := m.send(t, testHandler.UpdateQuickAction, withURLParam(newRequest(http.MethodPatch, "/api/quick-actions/"+id, tc.change), "id", id))
			if reply.status != tc.want {
				t.Fatalf("got %d %q, want %d", reply.status, reply.Code, tc.want)
			}
		})
	}
}

// A squad whose shared leader only some members may use is refused by code.
func TestSharedAgentQuickActionSquadNotSharedWithEveryone(t *testing.T) {
	m := newSharedAgentMatrix(t)
	if r := m.saveQuickAction(t, "public", "squad", m.squad); r.status != http.StatusBadRequest || r.Code != codeQuickActionSharedSquad {
		t.Errorf("team action: %d %q, want 400 %q", r.status, r.Code, codeQuickActionSharedSquad)
	}
	if r := m.saveQuickAction(t, "private", "squad", m.squad); r.status != http.StatusCreated {
		t.Errorf("personal action: %d %q", r.status, r.Code)
	}
	ordinary := dbfx.Agent(t, "Private leader", "", testutil.Cols{"permission_mode": "private"})
	if r := m.saveQuickAction(t, "public", "squad", dbfx.Squad(t, "Ordinary squad", ordinary)); r.status != http.StatusBadRequest || r.Code != "" {
		t.Errorf("squad of an ordinary agent: %d %q, want 400 without a code", r.status, r.Code)
	}
	m.shareWithWorkspace(t)
	if r := m.saveQuickAction(t, "public", "squad", m.squad); r.status != http.StatusCreated {
		t.Errorf("leader shared with the workspace: %d %q", r.status, r.Code)
	}
}
