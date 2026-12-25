package daemon

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
)

func TestGateResumeForTaskScopedRelayMCP(t *testing.T) {
	t.Parallel()
	const (
		relayed = `{"mcpServers":{"wiki":{"type":"http","url":"https://multica.example.test/api/relay/mcp/id"}}}`
		plain   = `{"mcpServers":{"wiki":{"type":"http","url":"https://wiki.example.test/mcp"}}}`
	)
	for _, tc := range []struct {
		name, provider string
		custom         bool
		config         string
		keep           bool
	}{
		{"built-in claude", "claude", false, relayed, true},
		{"custom claude command", "claude", true, relayed, false},
		{"codex", "codex", false, relayed, false},
		{"dsh", "dsh", false, relayed, false},
		{"unknown provider", "something-new", false, relayed, false},
		{"no provider", "", false, relayed, false},
		{"dsh without relay MCP", "dsh", false, plain, true},
		{"custom command without relay MCP", "claude", true, plain, true},
		{"no MCP config", "codex", false, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			task := Task{PriorSessionID: "session-1"}
			taskCtx := execenv.TaskContextForEnv{PriorSessionResumed: true}
			gateResumeForTaskScopedRelayMCP(&task, &taskCtx, tc.provider, tc.custom, json.RawMessage(tc.config), slog.New(slog.DiscardHandler))
			if kept := task.PriorSessionID == "session-1"; kept != tc.keep {
				t.Fatalf("session kept = %v, want %v", kept, tc.keep)
			}
			if taskCtx.PriorSessionResumed != tc.keep || taskCtx.PriorSessionResumeUnavailable == tc.keep || task.PriorSessionResumeUnavailable == tc.keep {
				t.Fatalf("resume notices do not match the decision: task=%v env=%+v", task.PriorSessionResumeUnavailable, taskCtx)
			}
		})
	}
}

// Run two turns through the real Claude adapter. The second must resume the
// first turn's session with the second task's relay address and credential.
func TestRunTaskClaudeResumeCarriesNewRelayMCPCredentials(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell-script agent fixture is POSIX-only")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
	capture := t.TempDir()
	fakeBin := filepath.Join(t.TempDir(), "claude")
	writeTestExecutable(t, fakeBin, []byte(`#!/bin/sh
printf '%s\n' "$@" > "$CAPTURE_DIR/args"
prev=
for arg in "$@"; do
  if [ "$prev" = "--mcp-config" ]; then cat "$arg" > "$CAPTURE_DIR/mcp"; fi
  prev=$arg
done
IFS= read -r _
printf '%s\n' '{"type":"system","session_id":"session-relay-resume"}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"session-relay-resume","result":"done"}'
`))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(srv.Close)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	d := &Daemon{
		client: NewClient(srv.URL), logger: logger, localPathLocks: NewLocalPathLocker(),
		workspaces: make(map[string]*workspaceState), activeEnvRoots: make(map[string]int),
		cfg: Config{
			DaemonID: "daemon-relay-resume", WorkspacesRoot: t.TempDir(), AgentTimeout: 20 * time.Second,
			ServerBaseURL: srv.URL, Agents: map[string]AgentEntry{"claude": {Path: fakeBin}},
		},
	}
	turn := func(name, priorSession, priorWorkDir string) (TaskResult, string, string) {
		t.Helper()
		config, err := json.Marshal(map[string]any{"mcpServers": map[string]any{"wiki": map[string]any{
			"type": "http", "url": "https://multica.example.test/api/relay/mcp/" + name,
			"headers": map[string]string{"Authorization": "Bearer token-" + name},
		}}})
		if err != nil {
			t.Fatal(err)
		}
		result, err := d.runTask(t.Context(), Task{
			ID: "task-" + name, WorkspaceID: "ws-relay-resume", IssueID: "issue-relay-resume",
			RuntimeID: "runtime-relay-resume", AgentID: "agent-relay-resume", AuthToken: "mat_fixture",
			PriorSessionID: priorSession, PriorWorkDir: priorWorkDir,
			Agent: &AgentData{ID: "agent-relay-resume", Name: "fixture", McpConfig: config,
				CustomEnv: map[string]string{"CAPTURE_DIR": capture}},
		}, "claude", 0, logger)
		if err != nil || result.Status != "completed" {
			t.Fatalf("turn %s = %+v, %v", name, result, err)
		}
		args, err := os.ReadFile(filepath.Join(capture, "args"))
		if err != nil {
			t.Fatal(err)
		}
		mcp, err := os.ReadFile(filepath.Join(capture, "mcp"))
		if err != nil {
			t.Fatal(err)
		}
		return result, string(args), string(mcp)
	}
	first, _, mcp := turn("first", "", "")
	if !strings.Contains(mcp, "Bearer token-first") {
		t.Fatalf("first turn MCP config: %s", mcp)
	}
	_, args, mcp := turn("second", first.SessionID, first.WorkDir)
	if !strings.Contains(args, "--resume\n"+first.SessionID+"\n") {
		t.Fatalf("second turn did not resume the session: %s", args)
	}
	if !strings.Contains(mcp, "/api/relay/mcp/second") || !strings.Contains(mcp, "Bearer token-second") || strings.Contains(mcp, "first") {
		t.Fatalf("second turn did not receive only its own relay credentials: %s", mcp)
	}
}
