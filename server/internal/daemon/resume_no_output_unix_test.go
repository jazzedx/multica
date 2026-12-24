//go:build unix

package daemon

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
	"github.com/multica-ai/multica/server/pkg/agent"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

func writeDshFixture(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "dsh")
	writeTestExecutable(t, path, []byte("#!/bin/sh\nset -eu\n"+body))
	return path
}

// TestResumeNoOutputFailureClassifiesOnlyTheSaturatedResumeShape pins the three
// shapes the VTX-340 guard has to keep apart.
//
// The only one that may fail is a resumed run that answered nothing at all:
// empty output, no task message, no tool call, at most one output token. A
// cold run with an empty output — and a run that did its work through tool
// calls and wrote no final message — keep the pre-existing completed path.
func TestResumeNoOutputFailureClassifiesOnlyTheSaturatedResumeShape(t *testing.T) {
	oneToken := map[string]agent.TokenUsage{"wei-s/claude-opus-5-5": {OutputTokens: 1}}
	toolRun := map[string]agent.TokenUsage{"wei-s/claude-opus-5-5": {OutputTokens: 420}}

	cases := []struct {
		name        string
		result      agent.Result
		prior       string
		messages    int
		tools       int32
		wantFailure string
	}{
		{
			name:        "VTX-340 resumed empty completion",
			result:      agent.Result{Status: "completed", SessionID: "saturated", Usage: oneToken},
			prior:       "saturated",
			wantFailure: taskfailure.ResumeNoOutputMessage,
		},
		{
			name:     "resumed run that did its work through tools",
			result:   agent.Result{Status: "completed", SessionID: "healthy", Usage: toolRun},
			prior:    "healthy",
			tools:    2,
			messages: 4,
		},
		{
			name:   "cold run with empty output",
			result: agent.Result{Status: "completed", SessionID: "fresh", Usage: oneToken},
		},
		{
			name:     "resumed run with a narrated message",
			result:   agent.Result{Status: "completed", Output: "done", SessionID: "healthy", Usage: oneToken},
			prior:    "healthy",
			messages: 1,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := resumeNoOutputFailure(tc.result, tc.prior, tc.messages, tc.tools)
			if tc.wantFailure == "" {
				if ok {
					t.Fatalf("resumeNoOutputFailure = %q, want no failure", got)
				}
				return
			}
			if !ok || got != tc.wantFailure {
				t.Fatalf("resumeNoOutputFailure = (%q, %v), want (%q, true)", got, ok, tc.wantFailure)
			}
		})
	}
}

// TestRunTaskSaturatedResumeEmptyCompletionFailsAndRetiresSession replays the
// VTX-340 incident end to end through runTask: a DSH task resumes a saturated
// session, DSH answers status=completed with an empty output and one output
// token, and no message at all reaches the daemon. The task must come back as
// a failure carrying context_overflow, with the saturated session retired so
// the next trigger starts fresh — never as a completed task that leaves the
// issue stuck on "agent finished".
func TestRunTaskSaturatedResumeEmptyCompletionFailsAndRetiresSession(t *testing.T) {
	redirectTestHome(t, t.TempDir())
	t.Setenv("MULTICA_TASK_CONFIG_ROOT", "")
	const saturated = "multica-saturated-340"
	bin := writeDshFixture(t, `
printf '%s\n' '{"v":1,"type":"ready","runtime":"dsh","plugin_version":"test","capabilities":{}}'
IFS= read -r command
printf '%s\n' '{"v":1,"type":"session","request_id":"task-saturated","session_id":"`+saturated+`","resumed":true}'
printf '%s\n' '{"v":1,"type":"usage","request_id":"task-saturated","provider":"wei-s","model":"claude-opus-5-5","input_tokens":0,"output_tokens":1,"cache_read_tokens":0,"cache_write_tokens":0}'
printf '%s\n' '{"v":1,"type":"result","request_id":"task-saturated","status":"completed","session_id":"`+saturated+`","output":"","resume_rejected":false,"stop_reason":"end_turn"}'
`)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{}`)) }))
	defer srv.Close()
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))
	d := &Daemon{
		client: NewClient(srv.URL), logger: logger,
		workspaces: make(map[string]*workspaceState), activeEnvRoots: make(map[string]int),
		runtimeIndex: map[string]Runtime{"rt-dsh": {ID: "rt-dsh", Provider: "dsh"}},
		cfg: Config{WorkspacesRoot: t.TempDir(), AgentTimeout: 30 * time.Second, ServerBaseURL: srv.URL,
			Agents: map[string]AgentEntry{"dsh": {Path: bin}}},
	}
	task := Task{
		ID: "task-saturated", WorkspaceID: "ws-dsh", RuntimeID: "rt-dsh", IssueID: "issue-dsh",
		AgentID: "agent-dsh", AuthToken: "mat_dsh_fixture", PriorSessionID: saturated,
		Agent: &AgentData{ID: "agent-dsh", Name: "DSH Agent"},
	}
	prior, err := execenv.Prepare(execenv.PrepareParams{
		WorkspacesRoot: d.cfg.WorkspacesRoot, WorkspaceID: task.WorkspaceID,
		TaskID: "prior-dsh", Provider: "dsh",
		Task: execenv.TaskContextForEnv{AgentID: task.AgentID, IssueID: task.IssueID},
	}, logger)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = prior.Cleanup(true) })
	prior.ReleaseLock()
	task.PriorWorkDir = prior.WorkDir

	result, err := d.runTask(context.Background(), task, "dsh", 0, logger)
	if err != nil {
		t.Fatalf("runTask: %v\n%s", err, logs.String())
	}
	if result.Status != "blocked" {
		t.Fatalf("status = %q, want blocked (result: %+v)\n%s", result.Status, result, logs.String())
	}
	if result.FailureReason != string(taskfailure.ReasonAgentContextOverflow) {
		t.Fatalf("failure_reason = %q, want %q", result.FailureReason, taskfailure.ReasonAgentContextOverflow)
	}
	if result.RetiredSessionID != saturated {
		t.Fatalf("retired_session_id = %q, want %q", result.RetiredSessionID, saturated)
	}
	if result.Comment == "" {
		t.Fatal("a failed resume must carry a readable explanation, not an empty comment")
	}
}

// TestRunTaskColdEmptyCompletionStaysCompleted is the control: the same empty
// output and one output token on a run that did NOT resume a session is the
// legitimate "did its work elsewhere" shape and must stay completed.
func TestRunTaskColdEmptyCompletionStaysCompleted(t *testing.T) {
	redirectTestHome(t, t.TempDir())
	t.Setenv("MULTICA_TASK_CONFIG_ROOT", "")
	bin := writeDshFixture(t, `
printf '%s\n' '{"v":1,"type":"ready","runtime":"dsh","plugin_version":"test","capabilities":{}}'
IFS= read -r command
printf '%s\n' '{"v":1,"type":"session","request_id":"task-cold","session_id":"fresh-cold","resumed":false}'
printf '%s\n' '{"v":1,"type":"result","request_id":"task-cold","status":"completed","session_id":"fresh-cold","output":"","resume_rejected":false,"stop_reason":"end_turn"}'
`)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{}`)) }))
	defer srv.Close()
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))
	d := &Daemon{
		client: NewClient(srv.URL), logger: logger,
		workspaces: make(map[string]*workspaceState), activeEnvRoots: make(map[string]int),
		runtimeIndex: map[string]Runtime{"rt-dsh": {ID: "rt-dsh", Provider: "dsh"}},
		cfg: Config{WorkspacesRoot: t.TempDir(), AgentTimeout: 30 * time.Second, ServerBaseURL: srv.URL,
			Agents: map[string]AgentEntry{"dsh": {Path: bin}}},
	}
	task := Task{
		ID: "task-cold", WorkspaceID: "ws-dsh", RuntimeID: "rt-dsh", IssueID: "issue-dsh",
		AgentID: "agent-dsh", AuthToken: "mat_dsh_fixture",
		Agent: &AgentData{ID: "agent-dsh", Name: "DSH Agent"},
	}
	result, err := d.runTask(context.Background(), task, "dsh", 0, logger)
	if err != nil {
		t.Fatalf("runTask: %v\n%s", err, logs.String())
	}
	if result.Status != "completed" {
		t.Fatalf("status = %q, want completed (result: %+v)\n%s", result.Status, result, logs.String())
	}
	if result.RetiredSessionID != "" {
		t.Fatalf("retired_session_id = %q, want none", result.RetiredSessionID)
	}
}
