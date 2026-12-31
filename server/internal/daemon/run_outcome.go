package daemon

import (
	"errors"

	"github.com/multica-ai/multica/server/internal/custom/runmetrics"
	"github.com/multica-ai/multica/server/internal/custom/sessionevidence"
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
	result.Evidence.Apply(o)
	if in.PriorWorkDir != "" && in.WorkDir != "" {
		o.WorkDirMatches = boolPtr(sameExistingDir(in.WorkDir, in.PriorWorkDir))
	}
	sessionevidence.Set(o, result, in.PriorSessionID, in.DropReason, in.FreshRetry)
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
	return &startupDiagnosticsError{err: err, diag: *runmetrics.NewDiagnostics(err, step, operation, path, processState)}
}

// startupOutcomeFromError converts a run startup error into an Outcome
// carrying structured diagnostics, or nil when the error is an ordinary
// agent/provider failure.
func startupOutcomeFromError(err error) *runoutcome.Outcome {
	return startupOutcomeForVersion(err, "")
}

func startupOutcomeForVersion(err error, version string) *runoutcome.Outcome {
	var tagged *startupDiagnosticsError
	if errors.As(err, &tagged) {
		return runmetrics.Versioned(tagged.diag, version)
	}
	var envErr *environmentSetupError
	return runmetrics.Startup(err, version, errors.As(err, &envErr), errors.Is(err, errInvalidTaskIdentity))
}

// preflightExecutable checks the resolved agent executable exists and is
// runnable before the environment is built. It returns a tagged diagnostic
// error naming the sanitized path and the observed OS error.
func preflightExecutable(path string) error {
	op, err := runmetrics.Resolve(path, lookPath)
	return withStartupDiagnostics(err, "preflight", op, path, "")
}

// preflightWorkDir checks the task working directory exists and is a
// directory before the agent process is launched.
func preflightWorkDir(dir string) error {
	return withStartupDiagnostics(runmetrics.CheckDirectory(dir), "preflight", "check_workdir", dir, "")
}
