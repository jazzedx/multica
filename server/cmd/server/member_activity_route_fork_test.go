package main

import (
	"context"
	"net/http"
	"testing"
)

// An agent run borrows its owner's identity. The owner may read what the
// workspace's people did; their agents may not read it for them.
func TestMemberActivityRouteRefusesTaskTokens(t *testing.T) {
	if testPool == nil {
		t.Skip("no database connection")
	}
	const path = "/api/dashboard/member-activity?days=7&tz=UTC"
	human := authRequest(t, http.MethodGet, path, nil)
	defer human.Body.Close()
	if human.StatusCode != http.StatusOK {
		t.Fatalf("owner: status = %d, want 200", human.StatusCode)
	}

	var agentID string
	if err := testPool.QueryRow(context.Background(), `
		SELECT id::text FROM agent WHERE workspace_id = $1 ORDER BY created_at LIMIT 1
	`, testWorkspaceID).Scan(&agentID); err != nil {
		t.Fatalf("load integration-test agent: %v", err)
	}
	token := mintAgentTaskToken(t, agentID, ensureAgentTask(t, agentID), testUserID)
	req, err := http.NewRequest(http.MethodGet, testServer.URL+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("task token: status = %d, want 403", resp.StatusCode)
	}
}
