package daemon

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestRunTaskGuardedFailsTheTaskAndKeepsTheDaemonAlive pins the recover
// boundary around one task's handler: a panic in preparation or execution must
// fail that task and be recorded with its stack, not take the whole daemon
// down (which failed every other in-flight task and took the runtime offline
// until someone restarted it).
func TestRunTaskGuardedFailsTheTaskAndKeepsTheDaemonAlive(t *testing.T) {
	var logs bytes.Buffer
	d := New(Config{
		ServerBaseURL:  "https://api.example.test",
		WorkspacesRoot: t.TempDir(),
		DaemonID:       "daemon-task-panic",
	}, slog.New(slog.NewTextHandler(&logs, nil)))

	var (
		mu      sync.Mutex
		reports []terminalTaskReport
	)
	d.terminalReportSend = func(_ context.Context, report terminalTaskReport, _ []time.Duration) error {
		mu.Lock()
		reports = append(reports, report)
		mu.Unlock()
		return nil
	}

	// The panic must be caught inside runTaskGuarded, not escape to the caller
	// (where it would kill the process).
	d.runTaskGuarded(Task{ID: "task-panic"}, func() {
		panic("execenv helper exploded")
	})

	mu.Lock()
	defer mu.Unlock()
	if len(reports) != 1 {
		t.Fatalf("terminal reports = %d, want 1", len(reports))
	}
	got := reports[0]
	if got.kind != terminalTaskReportFail {
		t.Errorf("report kind = %d, want fail", got.kind)
	}
	if got.taskID != "task-panic" {
		t.Errorf("report task = %q, want task-panic", got.taskID)
	}
	if !strings.Contains(got.errorMessage, "daemon task handler panicked") || !strings.Contains(got.errorMessage, "execenv helper exploded") {
		t.Errorf("report error = %q, want the panic message", got.errorMessage)
	}
	if got.failureReason == "" {
		t.Error("report failure_reason is empty, want a classified reason")
	}

	logged := logs.String()
	for _, want := range []string{"task handler panicked", "task=task-panic", "execenv helper exploded", "goroutine"} {
		if !strings.Contains(logged, want) {
			t.Errorf("daemon log %q does not contain %q", logged, want)
		}
	}
}

// TestRunTaskGuardedLeavesNormalTasksAlone keeps the guard invisible on the
// success path.
func TestRunTaskGuardedLeavesNormalTasksAlone(t *testing.T) {
	d := New(Config{
		ServerBaseURL:  "https://api.example.test",
		WorkspacesRoot: t.TempDir(),
		DaemonID:       "daemon-task-no-panic",
	}, slog.New(slog.NewTextHandler(&bytes.Buffer{}, nil)))
	called := false
	d.terminalReportSend = func(context.Context, terminalTaskReport, []time.Duration) error {
		t.Fatal("a normal task must not report a failure")
		return nil
	}
	d.runTaskGuarded(Task{ID: "task-ok"}, func() { called = true })
	if !called {
		t.Fatal("runTaskGuarded did not run the handler")
	}
}
