package execenv

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"
)

const preparationHelperFailMode = "execenv-preparation-helper-fail"

// TestPreparationHelperFailProcess is the child entry point for the helper
// failure diagnostics tests: it writes to both streams and exits non-zero.
func TestPreparationHelperFailProcess(t *testing.T) {
	if len(os.Args) == 0 || os.Args[len(os.Args)-1] != preparationHelperFailMode {
		return
	}
	fmt.Fprintln(os.Stdout, "stdout-marker: partial response")
	fmt.Fprintln(os.Stderr, "stderr-marker: helper exploded")
	os.Exit(3)
}

func preparationHelperFailCommand() []string {
	return []string{os.Args[0], "-test.run=^TestPreparationHelperFailProcess$", "--", preparationHelperFailMode}
}

// TestPreparationHelperFailureCarriesHelperOutputAndExitCode pins the
// diagnostics a preparation failure must carry. A bare "exit status 1" gave
// an operator no way to tell which helper ran, what it was asked to do, or
// what it printed before it died.
func TestPreparationHelperFailureCarriesHelperOutputAndExitCode(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))
	command := preparationHelperFailCommand()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, err := ReuseIsolated(ctx, command, ReuseParams{WorkDir: t.TempDir(), Provider: "claude"}, logger)
	if err == nil {
		t.Fatal("ReuseIsolated succeeded, want a helper failure")
	}

	message := err.Error()
	for _, want := range []string{
		"execenv: preparation helper failed",
		"helper=" + command[0],
		"action=reuse",
		"exit_code=3",
		"stdout-marker: partial response",
		"stderr-marker: helper exploded",
	} {
		if !strings.Contains(message, want) {
			t.Errorf("error %q does not contain %q", message, want)
		}
	}

	var failure *preparationHelperFailure
	if !asPreparationHelperFailure(err, &failure) {
		t.Fatalf("error %T does not unwrap to *preparationHelperFailure", err)
	}
	if failure.Helper != command[0] || failure.Action != preparationActionReuse || failure.ExitCode != 3 {
		t.Errorf("failure = %+v, want helper=%q action=reuse exit_code=3", failure, command[0])
	}
	if !strings.Contains(failure.Stdout, "stdout-marker") || !strings.Contains(failure.Stderr, "stderr-marker") {
		t.Errorf("failure streams = stdout %q stderr %q, want both markers", failure.Stdout, failure.Stderr)
	}

	logged := logs.String()
	for _, want := range []string{"preparation helper failed", "helper=" + command[0], "action=reuse", "exit_code=3", "stdout-marker", "stderr-marker"} {
		if !strings.Contains(logged, want) {
			t.Errorf("daemon log line %q does not contain %q", logged, want)
		}
	}
}

func TestPreparationHelperFailureForPrepareNamesPrepareAction(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, err := PrepareIsolated(ctx, preparationHelperFailCommand(), PrepareParams{
		WorkspacesRoot: t.TempDir(),
		WorkspaceID:    "ws-helper-failure",
		TaskID:         "12345678-1111-7222-8333-444444444444",
		Provider:       "claude",
		Task:           TaskContextForEnv{IssueID: "issue-helper-failure"},
	}, nil)
	if err == nil {
		t.Fatal("PrepareIsolated succeeded, want a helper failure")
	}
	if !strings.Contains(err.Error(), "action=prepare") || !strings.Contains(err.Error(), "exit_code=3") {
		t.Errorf("error = %q, want action=prepare and exit_code=3", err)
	}
}

// TestPreparationHelperOutputIsBounded keeps one bad run from flooding the log
// while retaining the opening context and the tail where the error lands.
func TestPreparationHelperOutputIsBounded(t *testing.T) {
	head := "HEAD-MARKER " + strings.Repeat("h", preparationHelperOutputLimit)
	tail := strings.Repeat("t", preparationHelperOutputLimit) + " TAIL-MARKER"
	got := boundPreparationHelperOutput(head + "\n" + tail)
	if len(got) > preparationHelperOutputLimit+64 {
		t.Errorf("bounded output is %d bytes, want at most %d", len(got), preparationHelperOutputLimit+64)
	}
	if !strings.Contains(got, "HEAD-MARKER") || !strings.Contains(got, "TAIL-MARKER") {
		t.Errorf("bounded output dropped head or tail: %q", got[:80])
	}
	if !strings.Contains(got, "[truncated]") {
		t.Error("bounded output has no truncation marker")
	}
}

func TestPreparationHelperOutputKeepsShortOutputIntact(t *testing.T) {
	if got := boundPreparationHelperOutput("  short output \n"); got != "short output" {
		t.Errorf("boundPreparationHelperOutput = %q, want %q", got, "short output")
	}
}

func asPreparationHelperFailure(err error, target **preparationHelperFailure) bool {
	for err != nil {
		if f, ok := err.(*preparationHelperFailure); ok {
			*target = f
			return true
		}
		u, ok := err.(interface{ Unwrap() error })
		if !ok {
			return false
		}
		err = u.Unwrap()
	}
	return false
}
