package agent

import (
	"context"
	"encoding/json"
	"log/slog"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

func TestParseDshModelID(t *testing.T) {
	got, err := parseDshModelID("deepseek-official/deepseek-v4%2Fflash")
	if err != nil {
		t.Fatal(err)
	}
	if got.Provider != "deepseek-official" || got.ID != "deepseek-v4/flash" {
		t.Fatalf("unexpected model: %#v", got)
	}
	if _, err := parseDshModelID("deepseek-v4-flash"); err == nil {
		t.Fatal("unqualified DSH model should fail")
	}
}

func TestBuildDshMCPServers(t *testing.T) {
	raw := json.RawMessage(`{"mcpServers":{"files":{"command":"node","args":["server.js"],"env":{"TOKEN":"value"}},"remote":{"type":"streamable-http","url":"https://mcp.example/rpc","headers":{"Authorization":"Bearer test"}}}}`)
	got, err := buildDshMCPServers(raw, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d MCP servers", len(got))
	}
	if got[0].Transport != "stdio" || got[0].Command != "node" || got[0].Env["TOKEN"] != "value" {
		t.Fatalf("bad stdio server: %#v", got[0])
	}
	if got[1].Transport != "streamable-http" || got[1].Headers["Authorization"] != "Bearer test" {
		t.Fatalf("bad HTTP server: %#v", got[1])
	}
}

func TestBuildDshMCPServersRejectsSSE(t *testing.T) {
	raw := json.RawMessage(`{"mcpServers":{"legacy":{"type":"sse","url":"https://mcp.example/sse"}}}`)
	if _, err := buildDshMCPServers(raw, slog.Default()); err == nil || !strings.Contains(err.Error(), "SSE") {
		t.Fatalf("expected SSE error, got %v", err)
	}
}

func TestDshLaunchArgsComposesTaskPatch(t *testing.T) {
	if got := strings.Join(dshLaunchArgs(""), " "); got != "--profile multica --stdio" {
		t.Fatalf("args without patch = %q", got)
	}
	if got := strings.Join(dshLaunchArgs("/task/dsh.patch.yml"), " "); got != "--profile multica --patch /task/dsh.patch.yml --stdio" {
		t.Fatalf("args with patch = %q", got)
	}
}

func TestDshBackendExecuteStreamsProtocol(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	bin := writeDshFixture(t, `
if [ "$1" != "--profile" ] || [ "$2" != "multica" ] || [ "$3" != "--stdio" ]; then exit 9; fi
printf '%s\n' '{"v":1,"type":"ready","runtime":"dsh","plugin_version":"test","capabilities":{}}'
IFS= read -r command
case "$command" in *'"type":"execute"'*) ;; *) exit 8 ;; esac
printf '%s\n' '{"v":1,"type":"session","request_id":"task-1","session_id":"session-1","resumed":false}'
printf '%s\n' '{"v":1,"type":"thinking","request_id":"task-1","content":"checking"}'
printf '%s\n' '{"v":1,"type":"tool_call","request_id":"task-1","call_id":"call-1","name":"bash","arguments":"{\"command\":\"pwd\"}"}'
printf '%s\n' '{"v":1,"type":"tool_result","request_id":"task-1","call_id":"call-1","name":"bash","output":"/work","is_error":false}'
printf '%s\n' '{"v":1,"type":"text","request_id":"task-1","content":"done"}'
printf '%s\n' '{"v":1,"type":"usage","request_id":"task-1","provider":"deepseek-official","model":"deepseek-v4-flash","input_tokens":12,"output_tokens":3,"cache_read_tokens":2}'
printf '%s\n' '{"v":1,"type":"result","request_id":"task-1","status":"completed","session_id":"session-1","output":"done","resume_rejected":false}'
`)
	b, err := New("dsh", Config{ExecutablePath: bin, TaskID: "task-1", Logger: slog.Default()})
	if err != nil {
		t.Fatal(err)
	}
	session, err := b.Execute(context.Background(), "say done", ExecOptions{Cwd: t.TempDir(), Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	var messages []Message
	for message := range session.Messages {
		messages = append(messages, message)
	}
	result := <-session.Result
	if result.Status != "completed" || result.Output != "done" || result.SessionID != "session-1" {
		t.Fatalf("bad result: %#v", result)
	}
	usage := result.Usage["deepseek-official/deepseek-v4-flash"]
	if usage.InputTokens != 12 || usage.OutputTokens != 3 || usage.CacheReadTokens != 2 {
		t.Fatalf("bad usage: %#v", usage)
	}
	if len(messages) != 5 || messages[0].SessionID != "session-1" || messages[2].Tool != "bash" {
		t.Fatalf("bad messages: %#v", messages)
	}
}

func TestDshBackendFailsTruncatedCompletedResult(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	const wantErr = "dsh stopped: the model hit its output length limit"
	for _, tc := range []struct {
		name       string
		status     string
		stopReason string
		output     string
		wantStatus string
		wantError  string
	}{
		{"max_tokens empty output", "completed", "max_tokens", "", "failed", wantErr},
		{"length partial output", "completed", "length", "partial answer", "failed", wantErr},
		{"max_output_tokens empty output", "completed", "max_output_tokens", "", "failed", wantErr},
		{"end_turn keeps completed", "completed", "end_turn", "done", "completed", ""},
		{"missing stop_reason keeps completed", "completed", "", "done", "completed", ""},
		{"already failed keeps its error", "failed", "max_tokens", "", "failed", "turn failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			errorField := ""
			if tc.status == "failed" {
				errorField = `,"error":{"code":"turn_failed","message":"turn failed"}`
			}
			stopField := ""
			if tc.stopReason != "" {
				stopField = `,"stop_reason":"` + tc.stopReason + `"`
			}
			bin := writeDshFixture(t, `
printf '%s\n' '{"v":1,"type":"ready","runtime":"dsh","plugin_version":"test","capabilities":{}}'
IFS= read -r command
printf '%s\n' '{"v":1,"type":"session","request_id":"task-stop","session_id":"session-stop","resumed":false}'
printf '%s\n' '{"v":1,"type":"result","request_id":"task-stop","status":"`+tc.status+`","session_id":"session-stop","output":"`+tc.output+`","resume_rejected":false`+stopField+errorField+`}'
`)
			b, err := New("dsh", Config{ExecutablePath: bin, TaskID: "task-stop", Logger: slog.Default()})
			if err != nil {
				t.Fatal(err)
			}
			session, err := b.Execute(context.Background(), "say done", ExecOptions{Cwd: t.TempDir(), Timeout: 5 * time.Second})
			if err != nil {
				t.Fatal(err)
			}
			for range session.Messages {
			}
			result := <-session.Result
			if result.Status != tc.wantStatus {
				t.Fatalf("status = %q, want %q (result: %#v)", result.Status, tc.wantStatus, result)
			}
			if tc.wantError != "" && !strings.Contains(result.Error, tc.wantError) {
				t.Fatalf("error = %q, want it to contain %q", result.Error, tc.wantError)
			}
			if result.SessionID != "session-stop" {
				t.Fatalf("session id = %q, want session-stop", result.SessionID)
			}
			// VTX-461: the raw provider stop reason must survive the adapter
			// even when the status was downgraded, so the server can classify
			// and display the real end reason.
			if result.StopReason != tc.stopReason {
				t.Fatalf("stop reason = %q, want %q", result.StopReason, tc.stopReason)
			}
			if tc.wantStatus == "failed" && tc.stopReason != "" {
				if reason := taskfailure.Classify(result.Error); reason == taskfailure.ReasonAgentContextOverflow {
					t.Fatalf("truncation error must not classify as context overflow: %q", result.Error)
				}
			}
		})
	}
}

// VTX-340: a DSH turn that ends because the resumed conversation no longer
// fits the context window must not pass as a completed empty result. Every
// structured token the runtime can use for that condition — stop_reason, the
// failed frame's error code, or status — becomes a failure whose text
// taskfailure classifies as context_overflow, so the daemon retires the
// saturated session instead of resuming it on the next trigger.
func TestDshBackendContextOverflowTerminationsFail(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	for _, tc := range []struct {
		name      string
		status    string
		extra     string
		wantError string
	}{
		{"stop_reason context_length_exceeded", "completed", `,"stop_reason":"context_length_exceeded"`, "context_length_exceeded"},
		{"stop_reason model_context_window_exceeded", "completed", `,"stop_reason":"model_context_window_exceeded"`, "model_context_window_exceeded"},
		{"stop_reason prompt_too_long", "completed", `,"stop_reason":"prompt_too_long"`, "prompt_too_long"},
		{"error code context_overflow", "failed", `,"error":{"code":"context_overflow","message":"request exceeds the model context"}`, "context_overflow"},
		{"status context_overflow", "context_overflow", ``, "context_overflow"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bin := writeDshFixture(t, `
printf '%s\n' '{"v":1,"type":"ready","runtime":"dsh","plugin_version":"test","capabilities":{}}'
IFS= read -r command
printf '%s\n' '{"v":1,"type":"session","request_id":"task-ctx","session_id":"session-ctx","resumed":true}'
printf '%s\n' '{"v":1,"type":"result","request_id":"task-ctx","status":"`+tc.status+`","session_id":"session-ctx","output":"","resume_rejected":false`+tc.extra+`}'
`)
			b, err := New("dsh", Config{ExecutablePath: bin, TaskID: "task-ctx", Logger: slog.Default()})
			if err != nil {
				t.Fatal(err)
			}
			session, err := b.Execute(context.Background(), "say done", ExecOptions{Cwd: t.TempDir(), ResumeSessionID: "session-ctx", Timeout: 5 * time.Second})
			if err != nil {
				t.Fatal(err)
			}
			for range session.Messages {
			}
			result := <-session.Result
			if result.Status != "failed" {
				t.Fatalf("status = %q, want failed (result: %#v)", result.Status, result)
			}
			if !strings.Contains(result.Error, tc.wantError) {
				t.Fatalf("error = %q, want it to name %q", result.Error, tc.wantError)
			}
			if got := taskfailure.Classify(result.Error); got != taskfailure.ReasonAgentContextOverflow {
				t.Fatalf("Classify(%q) = %q, want %q", result.Error, got, taskfailure.ReasonAgentContextOverflow)
			}
			if result.SessionID != "session-ctx" {
				t.Fatalf("session id = %q, want session-ctx", result.SessionID)
			}
		})
	}
}

// The VTX-340 raw frame shape: a runtime that reports the resumed-turn
// nothing as a clean completed result with no stop_reason. The adapter must
// keep it as the backend reported it (the empty-output decision needs the task
// message and tool counts, which only the daemon sees) and keep the session id
// so the daemon can retire it.
func TestDshBackendResumedEmptyCompletedKeepsSessionID(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	bin := writeDshFixture(t, `
printf '%s\n' '{"v":1,"type":"ready","runtime":"dsh","plugin_version":"test","capabilities":{}}'
IFS= read -r command
printf '%s\n' '{"v":1,"type":"session","request_id":"task-empty","session_id":"session-saturated","resumed":true}'
printf '%s\n' '{"v":1,"type":"result","request_id":"task-empty","status":"completed","session_id":"session-saturated","output":"","resume_rejected":false,"stop_reason":"end_turn"}'
`)
	b, err := New("dsh", Config{ExecutablePath: bin, TaskID: "task-empty", Logger: slog.Default()})
	if err != nil {
		t.Fatal(err)
	}
	session, err := b.Execute(context.Background(), "continue", ExecOptions{Cwd: t.TempDir(), ResumeSessionID: "session-saturated", Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	for range session.Messages {
	}
	result := <-session.Result
	if result.Status != "completed" || result.Output != "" || result.Error != "" {
		t.Fatalf("result = %#v, want completed with empty output and no error", result)
	}
	if result.SessionID != "session-saturated" {
		t.Fatalf("session id = %q, want session-saturated", result.SessionID)
	}
}

func TestDshBackendCancellationUsesProtocol(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	bin := writeDshFixture(t, `
printf '%s\n' '{"v":1,"type":"ready","runtime":"dsh","plugin_version":"test","capabilities":{}}'
IFS= read -r execute
printf '%s\n' '{"v":1,"type":"session","request_id":"task-cancel","session_id":"session-cancel","resumed":false}'
IFS= read -r cancel
case "$cancel" in *'"type":"cancel"'*) ;; *) exit 8 ;; esac
printf '%s\n' '{"v":1,"type":"result","request_id":"task-cancel","status":"cancelled","session_id":"session-cancel","output":"","resume_rejected":false}'
`)
	b, err := New("dsh", Config{ExecutablePath: bin, TaskID: "task-cancel", Logger: slog.Default()})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	session, err := b.Execute(ctx, "wait", ExecOptions{Cwd: t.TempDir(), Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	message := <-session.Messages
	if message.SessionID != "session-cancel" {
		t.Fatalf("bad session message: %#v", message)
	}
	cancel()
	for range session.Messages {
	}
	result := <-session.Result
	if result.Status != "cancelled" || result.SessionID != "session-cancel" {
		t.Fatalf("bad cancellation result: %#v", result)
	}
}

func TestDiscoverDshModels(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	bin := writeDshFixture(t, `
printf '%s\n' '{"v":1,"type":"models","models":[{"id":"deepseek-official/deepseek-v4-flash","label":"DeepSeek V4 Flash","provider":"DeepSeek","default":true,"thinking":{"supported_levels":[{"value":"high","label":"High"},{"value":"max","label":"Max"}],"default_level":"high"}}]}'
`)
	models, err := discoverDshModels(context.Background(), Command{Path: bin})
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 1 || !models[0].Default || models[0].Thinking == nil || models[0].Thinking.DefaultLevel != "high" {
		t.Fatalf("bad models: %#v", models)
	}
}

func writeDshFixture(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "dsh")
	writeTestExecutable(t, path, []byte("#!/bin/sh\nset -eu\n"+body))
	return path
}
