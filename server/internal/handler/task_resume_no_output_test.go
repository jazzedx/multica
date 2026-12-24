package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

// completeTaskRequest drives CompleteTask with a raw JSON body the way an
// installed daemon posts its terminal report.
func completeTaskRequest(t *testing.T, taskID string, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	req := newOwnerDaemonRequest("POST", "/api/daemon/tasks/"+taskID+"/complete", body)
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("taskId", taskID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	testHandler.CompleteTask(w, req)
	return w
}

// TestCompleteTask_ResumeNoOutputFromOlderDaemonIsRecordedAsFailed is the
// server boundary for VTX-340.
//
// A daemon that predates the resume-no-output guard reports a saturated
// session's empty completion as a clean success: empty output, the same
// session id an earlier task already recorded, no task message and a 1-token
// output. Without this boundary the issue shows "agent finished" while nothing
// happened, and every later trigger resumes the same saturated session. The
// boundary must re-route it to a failure and retire that session, using only
// what the task row already holds.
func TestCompleteTask_ResumeNoOutputFromOlderDaemonIsRecordedAsFailed(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}

	ctx := context.Background()

	var agentID, runtimeID string
	if err := testPool.QueryRow(ctx, `
		SELECT a.id, a.runtime_id FROM agent a WHERE a.workspace_id = $1 LIMIT 1
	`, testWorkspaceID).Scan(&agentID, &runtimeID); err != nil {
		t.Fatalf("setup: get agent: %v", err)
	}

	var issueID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO issue (workspace_id, title, status, priority, creator_id, creator_type, number, position)
		VALUES ($1, 'vtx-340 resume no output fixture', 'in_progress', 'none', $2, 'member', 6372, 0)
		RETURNING id
	`, testWorkspaceID, testUserID).Scan(&issueID); err != nil {
		t.Fatalf("setup: create issue: %v", err)
	}
	t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM issue WHERE id = $1`, issueID) })

	const saturated = "sess-saturated-340"
	// The earlier terminal task that recorded the saturated session. Resume
	// lookups hand this id to the next task on (agent, issue).
	var priorTaskID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO agent_task_queue (agent_id, runtime_id, issue_id, status, priority, started_at, completed_at, session_id)
		VALUES ($1, $2, $3, 'completed', 0, now() - interval '1 hour', now() - interval '1 hour', $4)
		RETURNING id
	`, agentID, runtimeID, issueID, saturated).Scan(&priorTaskID); err != nil {
		t.Fatalf("setup: create prior task: %v", err)
	}
	t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM agent_task_queue WHERE id = $1`, priorTaskID) })

	var taskID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO agent_task_queue (agent_id, runtime_id, issue_id, status, priority, started_at)
		VALUES ($1, $2, $3, 'running', 0, now())
		RETURNING id
	`, agentID, runtimeID, issueID).Scan(&taskID); err != nil {
		t.Fatalf("setup: create task: %v", err)
	}
	t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM agent_task_queue WHERE id = $1`, taskID) })
	if _, err := testPool.Exec(ctx, `
		INSERT INTO task_usage (task_id, provider, model, output_tokens) VALUES ($1, 'wei-s', 'claude-opus-5-5', 1)
	`, taskID); err != nil {
		t.Fatalf("setup: task usage: %v", err)
	}

	w := completeTaskRequest(t, taskID, map[string]any{
		"output":     "",
		"session_id": saturated,
		"work_dir":   "/tmp/vtx340",
	})
	if w.Code != http.StatusOK {
		t.Fatalf("CompleteTask: expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var status, failureReason, retired string
	if err := testPool.QueryRow(ctx, `
		SELECT status, COALESCE(failure_reason, ''), COALESCE(retired_session_id, '')
		FROM agent_task_queue WHERE id = $1
	`, taskID).Scan(&status, &failureReason, &retired); err != nil {
		t.Fatalf("read task: %v", err)
	}
	if status != "failed" {
		t.Fatalf("task status = %q, want failed — a resumed session that answered nothing did no work", status)
	}
	if failureReason != string(taskfailure.ReasonAgentContextOverflow) {
		t.Fatalf("failure_reason = %q, want %q", failureReason, taskfailure.ReasonAgentContextOverflow)
	}
	if retired != saturated {
		t.Fatalf("retired_session_id = %q, want %q", retired, saturated)
	}

	got, err := testHandler.Queries.GetLastTaskSession(ctx, db.GetLastTaskSessionParams{
		AgentID: parseUUID(agentID),
		IssueID: parseUUID(issueID),
	})
	if err == nil && got.SessionID.Valid && got.SessionID.String == saturated {
		t.Fatal("the saturated session is still offered as the resume pointer")
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("GetLastTaskSession: %v", err)
	}
}

// TestCompleteTask_EmptyOutputControlsStillComplete are the shapes that must
// keep the existing empty-output success path at the /complete boundary: a
// cold run (no earlier task recorded that session id) and a resumed run that
// did work through tool calls (task messages present).
func TestCompleteTask_EmptyOutputControlsStillComplete(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}

	ctx := context.Background()

	var agentID, runtimeID string
	if err := testPool.QueryRow(ctx, `
		SELECT a.id, a.runtime_id FROM agent a WHERE a.workspace_id = $1 LIMIT 1
	`, testWorkspaceID).Scan(&agentID, &runtimeID); err != nil {
		t.Fatalf("setup: get agent: %v", err)
	}

	cases := []struct {
		name         string
		number       int32
		withMessages bool
	}{
		{name: "cold session with empty output", number: 6373},
		{name: "resumed run that used tools", number: 6374, withMessages: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var issueID string
			if err := testPool.QueryRow(ctx, `
				INSERT INTO issue (workspace_id, title, status, priority, creator_id, creator_type, number, position)
				VALUES ($1, 'vtx-340 control fixture', 'in_progress', 'none', $2, 'member', $3, 0)
				RETURNING id
			`, testWorkspaceID, testUserID, tc.number).Scan(&issueID); err != nil {
				t.Fatalf("setup: create issue: %v", err)
			}
			t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM issue WHERE id = $1`, issueID) })

			const sessionID = "sess-control-340"
			if tc.withMessages {
				var priorTaskID string
				if err := testPool.QueryRow(ctx, `
					INSERT INTO agent_task_queue (agent_id, runtime_id, issue_id, status, priority, started_at, completed_at, session_id)
					VALUES ($1, $2, $3, 'completed', 0, now() - interval '1 hour', now() - interval '1 hour', $4)
					RETURNING id
				`, agentID, runtimeID, issueID, sessionID).Scan(&priorTaskID); err != nil {
					t.Fatalf("setup: create prior task: %v", err)
				}
				t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM agent_task_queue WHERE id = $1`, priorTaskID) })
			}

			var taskID string
			if err := testPool.QueryRow(ctx, `
				INSERT INTO agent_task_queue (agent_id, runtime_id, issue_id, status, priority, started_at)
				VALUES ($1, $2, $3, 'running', 0, now())
				RETURNING id
			`, agentID, runtimeID, issueID).Scan(&taskID); err != nil {
				t.Fatalf("setup: create task: %v", err)
			}
			t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM agent_task_queue WHERE id = $1`, taskID) })

			if tc.withMessages {
				if _, err := testPool.Exec(ctx, `
					INSERT INTO task_message (task_id, seq, type, tool, content)
					VALUES ($1, 1, 'tool_use', 'bash', '')
				`, taskID); err != nil {
					t.Fatalf("setup: task message: %v", err)
				}
			}

			w := completeTaskRequest(t, taskID, map[string]any{
				"output":     "",
				"session_id": sessionID,
			})
			if w.Code != http.StatusOK {
				t.Fatalf("CompleteTask: expected 200, got %d: %s", w.Code, w.Body.String())
			}

			var status string
			if err := testPool.QueryRow(ctx, `SELECT status FROM agent_task_queue WHERE id = $1`, taskID).Scan(&status); err != nil {
				t.Fatalf("read task: %v", err)
			}
			if status != "completed" {
				t.Fatalf("task status = %q, want completed", status)
			}
		})
	}
}
