package daemon

import (
	"github.com/multica-ai/multica/server/pkg/agent"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

// buildRunOutcome assembles the structured end-of-run description from the
// adapter's final result and the session-resume decision made in runTask.
// priorSessionID is the session the task was claimed with (before any
// fresh-session fallback cleared it); freshRetry reports that the daemon
// abandoned the requested session and started over.
func buildRunOutcome(result agent.Result, priorSessionID string, freshRetry bool) *runoutcome.Outcome {
	o := &runoutcome.Outcome{
		StopReason:           result.StopReason,
		LastTurnOutputTokens: result.LastTurnOutputTokens,
		RunOutputTokens:      result.RunOutputTokens,
	}
	if priorSessionID == "" {
		o.ResumeStatus = runoutcome.ResumeNotRequested
		return o
	}
	switch {
	case freshRetry && result.SessionID != "" && result.SessionID != priorSessionID:
		o.ResumeStatus = runoutcome.ResumeNewSession
		o.ResumeReason = "fresh_session_fallback"
	case result.ResumeRejected:
		o.ResumeStatus = runoutcome.ResumeRejected
		o.ResumeReason = "resume_rejected"
	case result.SessionID == priorSessionID:
		o.ResumeStatus = runoutcome.ResumeResumed
	case result.SessionID != "":
		o.ResumeStatus = runoutcome.ResumeNewSession
		o.ResumeReason = "session_changed"
	default:
		o.ResumeStatus = runoutcome.ResumeUnknown
	}
	return o
}
