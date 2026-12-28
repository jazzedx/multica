package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/pkg/agent"
)

// TestQuickCreateIssueFeedbackRef covers the experience-feedback handover
// flow through the agent quick-create endpoint: the feedback_ref is validated
// against the hub permissions and carried into the quick-create task context
// so the issue creation links the feedback automatically.
func TestQuickCreateIssueFeedbackRef(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	withExperienceFeedbackV1(t)

	var runtimeID, agentID string
	if err := testPool.QueryRow(ctx,
		`SELECT id, runtime_id FROM agent WHERE workspace_id = $1 LIMIT 1`,
		testWorkspaceID,
	).Scan(&agentID, &runtimeID); err != nil {
		t.Fatalf("fetch agent: %v", err)
	}
	if _, err := testPool.Exec(ctx,
		`UPDATE agent_runtime SET metadata = jsonb_build_object('cli_version', $1::text) WHERE id = $2`,
		agent.MinQuickCreateFieldsCLIVersion, runtimeID,
	); err != nil {
		t.Fatalf("bump runtime cli_version: %v", err)
	}
	t.Cleanup(func() {
		testPool.Exec(context.Background(),
			`UPDATE agent_runtime SET metadata = '{}'::jsonb WHERE id = $1`, runtimeID)
	})

	prevHub := testHandler.cfg.ExperienceFeedbackHubSlug
	t.Cleanup(func() { testHandler.cfg.ExperienceFeedbackHubSlug = prevHub })
	testHandler.cfg.ExperienceFeedbackHubSlug = handlerTestWorkspaceSlug

	countQuickCreateTasks := func(t *testing.T) int {
		t.Helper()
		var count int
		if err := testPool.QueryRow(context.Background(),
			`SELECT COUNT(*) FROM agent_task_queue WHERE agent_id = $1 AND context->>'type' = 'quick_create'`,
			agentID,
		).Scan(&count); err != nil {
			t.Fatalf("count quick-create tasks: %v", err)
		}
		return count
	}
	cleanupTask := func(t *testing.T, taskID string) {
		t.Helper()
		t.Cleanup(func() {
			_, _ = testPool.Exec(context.Background(), `DELETE FROM agent_task_queue WHERE id = $1`, taskID)
		})
	}
	createFeedback := func(t *testing.T, title, status string) ExperienceFeedbackListItem {
		t.Helper()
		f := createExperienceFeedbackForTest(t, title)
		t.Cleanup(func() {
			_, _ = testPool.Exec(context.Background(), `DELETE FROM experience_feedback WHERE id = $1`, f.ID)
		})
		if status != "pending" {
			if _, err := testPool.Exec(context.Background(),
				`UPDATE experience_feedback SET status = $2 WHERE id = $1`, f.ID, status); err != nil {
				t.Fatalf("set feedback status: %v", err)
			}
		}
		return f
	}

	t.Run("accepted feedback is threaded into the task context", func(t *testing.T) {
		f := createFeedback(t, "Quick-create handover", "accepted")
		w := httptest.NewRecorder()
		req := newRequest("POST", "/api/issues/quick-create", map[string]any{
			"agent_id":     agentID,
			"prompt":       "Create the handover issue",
			"feedback_ref": f.DisplayID,
		})
		testHandler.QuickCreateIssue(w, req)
		if w.Code != http.StatusAccepted {
			t.Fatalf("expected 202, got %d: %s", w.Code, w.Body.String())
		}
		var resp QuickCreateIssueResponse
		if err := json.NewDecoder(w.Body).Decode(&resp); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		cleanupTask(t, resp.TaskID)

		var contextJSON []byte
		if err := testPool.QueryRow(ctx,
			`SELECT context FROM agent_task_queue WHERE id = $1`, resp.TaskID,
		).Scan(&contextJSON); err != nil {
			t.Fatalf("load task context: %v", err)
		}
		var qc service.QuickCreateContext
		if err := json.Unmarshal(contextJSON, &qc); err != nil {
			t.Fatalf("unmarshal context: %v", err)
		}
		if qc.FeedbackID != f.ID {
			t.Fatalf("feedback_id = %q, want %q", qc.FeedbackID, f.ID)
		}
	})

	t.Run("pending feedback cannot be handed over", func(t *testing.T) {
		f := createFeedback(t, "Pending feedback", "pending")
		before := countQuickCreateTasks(t)
		w := httptest.NewRecorder()
		req := newRequest("POST", "/api/issues/quick-create", map[string]any{
			"agent_id":     agentID,
			"prompt":       "Create the handover issue",
			"feedback_ref": f.ID,
		})
		testHandler.QuickCreateIssue(w, req)
		if w.Code != http.StatusConflict {
			t.Fatalf("expected 409, got %d: %s", w.Code, w.Body.String())
		}
		if got := countQuickCreateTasks(t); got != before {
			t.Fatalf("pending feedback must not enqueue a task: expected %d, got %d", before, got)
		}
	})

	t.Run("already linked feedback is rejected", func(t *testing.T) {
		f := createFeedback(t, "Linked feedback", "accepted")
		issueID := seedExperienceFeedbackIssue(t)
		if _, err := testPool.Exec(ctx,
			`UPDATE experience_feedback SET linked_issue_id = $2 WHERE id = $1`, f.ID, issueID); err != nil {
			t.Fatalf("link feedback: %v", err)
		}
		before := countQuickCreateTasks(t)
		w := httptest.NewRecorder()
		req := newRequest("POST", "/api/issues/quick-create", map[string]any{
			"agent_id":     agentID,
			"prompt":       "Create the handover issue",
			"feedback_ref": f.DisplayID,
		})
		testHandler.QuickCreateIssue(w, req)
		if w.Code != http.StatusConflict {
			t.Fatalf("expected 409, got %d: %s", w.Code, w.Body.String())
		}
		if got := countQuickCreateTasks(t); got != before {
			t.Fatalf("linked feedback must not enqueue a task: expected %d, got %d", before, got)
		}
	})

	t.Run("unknown feedback is not found", func(t *testing.T) {
		before := countQuickCreateTasks(t)
		w := httptest.NewRecorder()
		req := newRequest("POST", "/api/issues/quick-create", map[string]any{
			"agent_id":     agentID,
			"prompt":       "Create the handover issue",
			"feedback_ref": "019ec09d-6222-722b-bdfa-427b105d80be",
		})
		testHandler.QuickCreateIssue(w, req)
		if w.Code != http.StatusNotFound {
			t.Fatalf("expected 404, got %d: %s", w.Code, w.Body.String())
		}
		if got := countQuickCreateTasks(t); got != before {
			t.Fatalf("unknown feedback must not enqueue a task: expected %d, got %d", before, got)
		}
	})

	t.Run("non hub member is forbidden", func(t *testing.T) {
		f := createFeedback(t, "Hub feedback", "accepted")
		otherWS := createUnrelatedWorkspaceForTest(t)
		var otherSlug string
		if err := testPool.QueryRow(ctx, `SELECT slug FROM workspace WHERE id = $1`, otherWS).Scan(&otherSlug); err != nil {
			t.Fatalf("load other workspace slug: %v", err)
		}
		testHandler.cfg.ExperienceFeedbackHubSlug = otherSlug
		defer func() { testHandler.cfg.ExperienceFeedbackHubSlug = handlerTestWorkspaceSlug }()

		before := countQuickCreateTasks(t)
		w := httptest.NewRecorder()
		req := newRequest("POST", "/api/issues/quick-create", map[string]any{
			"agent_id":     agentID,
			"prompt":       "Create the handover issue",
			"feedback_ref": f.DisplayID,
		})
		testHandler.QuickCreateIssue(w, req)
		if w.Code != http.StatusForbidden {
			t.Fatalf("expected 403, got %d: %s", w.Code, w.Body.String())
		}
		if got := countQuickCreateTasks(t); got != before {
			t.Fatalf("forbidden feedback must not enqueue a task: expected %d, got %d", before, got)
		}
	})
}
