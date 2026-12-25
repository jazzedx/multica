package main

import (
	"net/http"
	"testing"

	"github.com/google/uuid"
)

func TestWorkflowReuseRequiresHuman(t *testing.T) {
	path := "/api/issue-workflows/" + uuid.NewString() + "/reuse"
	human := authRequest(t, http.MethodPost, path, map[string]any{})
	defer human.Body.Close()
	if human.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected request validation, got %d", human.StatusCode)
	}
	var agent string
	if err := testPool.QueryRow(t.Context(), "SELECT id FROM agent WHERE workspace_id=$1 AND runtime_id IS NOT NULL LIMIT 1", testWorkspaceID).Scan(&agent); err != nil {
		t.Fatal(err)
	}
	machine := authRequestWithAgent(t, http.MethodPost, path, map[string]any{}, agent)
	defer machine.Body.Close()
	if machine.StatusCode != http.StatusForbidden {
		t.Fatalf("task token returned %d", machine.StatusCode)
	}
}
