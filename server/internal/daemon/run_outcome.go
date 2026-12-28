package daemon

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/pkg/agent"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

// runOutcomeInput carries the evidence buildRunOutcome needs beyond the
// adapter's final result.
type runOutcomeInput struct {
	// PriorSessionID and PriorWorkDir are what the task was claimed with,
	// captured before any resume gate cleared them.
	PriorSessionID string
	PriorWorkDir   string
	// WorkDir is the directory the run actually executed in.
	WorkDir string
	// FreshRetry reports the daemon abandoned the requested session and
	// started over.
	FreshRetry bool
	// DropReason records why a resume gate dropped the requested session
	// before launch (for example working_directory_changed).
	DropReason string
	// RuntimeID, Model and ParentRunID describe the executing environment.
	RuntimeID   string
	Model       string
	ParentRunID string
}

// buildRunOutcome assembles the structured end-of-run description.
func buildRunOutcome(result agent.Result, in runOutcomeInput) *runoutcome.Outcome {
	o := &runoutcome.Outcome{
		StopReason:           result.StopReason,
		LastTurnOutputTokens: result.LastTurnOutputTokens,
		RunOutputTokens:      result.RunOutputTokens,
		RuntimeID:            in.RuntimeID,
		Model:                in.Model,
		ParentRunID:          in.ParentRunID,
	}
	requested := in.PriorSessionID != ""
	rejected := requested && result.ResumeRejected
	o.ResumeRequested = boolPtr(requested)
	o.ResumeRejected = boolPtr(rejected)
	if requested {
		o.RequestedSessionID = in.PriorSessionID
	}
	if result.SessionID != "" {
		o.ActualSessionID = result.SessionID
	}
	if in.PriorWorkDir != "" && in.WorkDir != "" {
		o.WorkDirMatches = boolPtr(sameExistingDir(in.WorkDir, in.PriorWorkDir))
	}
	if !requested {
		o.ResumeStatus = runoutcome.ResumeNotRequested
		o.Resumed = boolPtr(false)
		return o
	}
	switch {
	case rejected:
		o.ResumeStatus = runoutcome.ResumeRejected
		o.ResumeReason = "resume_rejected"
		o.Resumed = boolPtr(false)
	case in.FreshRetry && result.SessionID != "" && result.SessionID != in.PriorSessionID:
		o.ResumeStatus = runoutcome.ResumeNewSession
		o.ResumeReason = "fresh_session_fallback"
		o.Resumed = boolPtr(false)
	case result.SessionID == in.PriorSessionID:
		o.ResumeStatus = runoutcome.ResumeResumed
		o.Resumed = boolPtr(true)
	case in.DropReason != "":
		// The session was dropped before launch because it was not reachable
		// from this run (directory changed, role/identity incompatible, …).
		o.ResumeStatus = runoutcome.ResumeRejected
		o.ResumeReason = in.DropReason
		o.Resumed = boolPtr(false)
	case result.SessionID != "":
		o.ResumeStatus = runoutcome.ResumeNewSession
		o.ResumeReason = "session_changed"
		o.Resumed = boolPtr(false)
	default:
		o.ResumeStatus = runoutcome.ResumeUnknown
		o.Resumed = nil
	}
	return o
}

func boolPtr(v bool) *bool { return &v }

// startupDiagnosticsError tags a run startup failure with the structured
// diagnostics the server stores on the completion row.
type startupDiagnosticsError struct {
	err  error
	diag runoutcome.Diagnostics
}

func (e *startupDiagnosticsError) Error() string { return e.err.Error() }
func (e *startupDiagnosticsError) Unwrap() error { return e.err }

// withStartupDiagnostics wraps err with structured pre-flight diagnostics.
// The path is sanitized (home prefix stripped) before it is stored.
func withStartupDiagnostics(err error, step, operation, path string, processState string) error {
	if err == nil {
		return nil
	}
	return &startupDiagnosticsError{
		err: err,
		diag: runoutcome.Diagnostics{
			Step:         step,
			Operation:    operation,
			Path:         sanitizeDiagnosticPath(path),
			ProcessState: processState,
			SystemError:  redactDiagnosticText(err.Error()),
			At:           time.Now().UTC().Format(time.RFC3339),
		},
	}
}

// startupOutcomeFromError converts a run startup error into an Outcome
// carrying structured diagnostics, or nil when the error is an ordinary
// agent/provider failure.
func startupOutcomeFromError(err error) *runoutcome.Outcome {
	if err == nil {
		return nil
	}
	var tagged *startupDiagnosticsError
	if errors.As(err, &tagged) {
		return &runoutcome.Outcome{Diagnostics: &tagged.diag}
	}
	var envErr *environmentSetupError
	if errors.As(err, &envErr) {
		return &runoutcome.Outcome{Diagnostics: &runoutcome.Diagnostics{
			Step:        "environment",
			Operation:   "prepare_environment",
			SystemError: redactDiagnosticText(envErr.Error()),
			At:          time.Now().UTC().Format(time.RFC3339),
		}}
	}
	if errors.Is(err, errInvalidTaskIdentity) {
		return &runoutcome.Outcome{Diagnostics: &runoutcome.Diagnostics{
			Step:        "preflight",
			Operation:   "validate_task_identity",
			SystemError: redactDiagnosticText(err.Error()),
			At:          time.Now().UTC().Format(time.RFC3339),
		}}
	}
	return nil
}

// preflightExecutable checks the resolved agent executable exists and is
// runnable before the environment is built. It returns a tagged diagnostic
// error naming the sanitized path and the observed OS error.
func preflightExecutable(path string) error {
	if strings.TrimSpace(path) == "" {
		return withStartupDiagnostics(errors.New("agent executable path is empty"), "preflight", "resolve_executable", "", "")
	}
	if _, err := lookPath(path); err != nil {
		return withStartupDiagnostics(err, "preflight", "resolve_executable", path, "")
	}
	info, err := os.Stat(path)
	if err != nil {
		return withStartupDiagnostics(err, "preflight", "stat_executable", path, "")
	}
	if info.IsDir() {
		return withStartupDiagnostics(errors.New("agent executable path is a directory"), "preflight", "stat_executable", path, "")
	}
	return nil
}

// preflightWorkDir checks the task working directory exists and is a
// directory before the agent process is launched.
func preflightWorkDir(dir string) error {
	if strings.TrimSpace(dir) == "" {
		return withStartupDiagnostics(errors.New("task working directory is empty"), "preflight", "check_workdir", "", "")
	}
	info, err := os.Stat(dir)
	if err != nil {
		return withStartupDiagnostics(err, "preflight", "check_workdir", dir, "")
	}
	if !info.IsDir() {
		return withStartupDiagnostics(errors.New("task working directory is not a directory"), "preflight", "check_workdir", dir, "")
	}
	return nil
}

func sanitizeDiagnosticPath(path string) string {
	if path == "" {
		return ""
	}
	clean := filepath.Clean(path)
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		if clean == home {
			return "~"
		}
		if strings.HasPrefix(clean, home+string(os.PathSeparator)) {
			return "~" + clean[len(home):]
		}
	}
	return clean
}

func redactDiagnosticText(text string) string {
	text = strings.TrimSpace(text)
	if len(text) > 500 {
		text = text[:500] + "…"
	}
	return text
}
