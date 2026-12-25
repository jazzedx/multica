package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// A busy agent can have two concurrent quick creates. Only the authenticated
// run may consume its own request, even when the two drafts differ.
func TestCreateIssueQuickCreateOriginBoundToActiveRun(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	agentID := dbfx.Agent(t, "Quick create origin", runtimeID)
	newRun := func() string {
		return dbfx.Task(t, agentID, testutil.Cols{
			"runtime_id": runtimeID, "status": "running", "originator_user_id": testUserID, "accountable_user_id": testUserID,
			"context": fmt.Sprintf(`{"type":"quick_create","requester_id":%q,"workspace_id":%q,"prompt":"Draft"}`, testUserID, testWorkspaceID),
		})
	}
	origin, other := newRun(), newRun()
	submit := func(title, task string, want int) {
		t.Helper()
		req := newRequest("POST", "/api/issues?workspace_id="+testWorkspaceID, map[string]any{
			"title": title, "origin_type": "quick_create", "origin_id": origin,
		})
		if task != "" {
			req.Header.Set("X-Actor-Source", "task_token")
			req.Header.Set("X-Agent-ID", agentID)
			req.Header.Set("X-Task-ID", task)
		}
		w := httptest.NewRecorder()
		testHandler.CreateIssue(w, req)
		if w.Code != want {
			t.Fatalf("%s: got %d, want %d: %s", title, w.Code, want, w.Body.String())
		}
		if w.Code == http.StatusCreated {
			var result IssueResponse
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || result.ID == "" {
				t.Fatalf("missing created issue: %v", err)
			}
			t.Cleanup(func() {
				req := withURLParam(newRequest("DELETE", "/api/issues/"+result.ID, nil), "id", result.ID)
				testHandler.DeleteIssue(httptest.NewRecorder(), req)
			})
		}
	}
	submit("Member submission", "", http.StatusForbidden)
	submit("Concurrent run", other, http.StatusForbidden)
	submit("Original draft", origin, http.StatusCreated)
	submit("Different draft for the same run", origin, http.StatusConflict)
	var count int
	if err := testPool.QueryRow(t.Context(), `SELECT count(*) FROM issue WHERE workspace_id=$1 AND origin_type='quick_create' AND origin_id=$2`, testWorkspaceID, origin).Scan(&count); err != nil || count != 1 {
		t.Fatalf("issues for run = %d, want 1: %v", count, err)
	}
}
