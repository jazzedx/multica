package main

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"

	dbfx "github.com/multica-ai/multica/server/internal/testutil"
)

// The names of personal copies are for the workspace's people. The route must
// not be taken for an agent id, and a guest gets an empty list rather than a
// refusal, because shared components read it for everybody.
func TestPersonalCopiesRoute(t *testing.T) {
	if testPool == nil {
		t.Skip("no database connection")
	}
	const path = "/api/agents/personal-copies"
	f := dbfx.New(testPool, testWorkspaceID, testUserID)
	source := f.Agent(t, "Route reviewer", "", dbfx.Cols{"share_definition": true, "permission_mode": "public_to"})
	copyID := f.Agent(t, "Route reviewer · Alex", f.Runtime(t, "Route computer"), dbfx.Cols{"definition_source_id": source})

	get := func(token string) []map[string]any {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, testServer.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Workspace-ID", testWorkspaceID)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var rows []map[string]any
		if resp.StatusCode != http.StatusOK || json.NewDecoder(resp.Body).Decode(&rows) != nil || rows == nil {
			t.Fatalf("status = %d, want 200 with a list", resp.StatusCode)
		}
		return rows
	}
	as := func(role string) string {
		email := "copies-" + role + "-" + uuid.NewString() + "@example.test"
		user := f.User(t, "Copies "+role, email)
		f.Member(t, testWorkspaceID, user, role)
		token, err := generateTestJWT(user, email, "Copies "+role)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}

	named := false
	for _, row := range get(as("member")) {
		named = named || (row["id"] == copyID && row["name"] == "Route reviewer · Alex")
	}
	if !named {
		t.Error("a member does not get the copy's name")
	}
	if rows := get(as("guest")); len(rows) != 0 {
		t.Errorf("a guest got %v", rows)
	}
	if rows := get(mintAgentTaskToken(t, copyID, ensureAgentTask(t, copyID), testUserID)); len(rows) != 0 {
		t.Errorf("an agent run got %v", rows)
	}
}
