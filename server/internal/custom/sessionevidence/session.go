// Package sessionevidence classifies a resume from positive runtime signals.
package sessionevidence

import (
	"github.com/multica-ai/multica/server/pkg/agent"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

func Set(o *runoutcome.Outcome, r agent.Result, prior, reason string, fresh bool) {
	requested := prior != "" || reason != ""
	rejected := requested && (reason != "" || r.ResumeRejected || r.ResumeRejectedTransient || fresh)
	resumed := false
	o.ResumeRequested = &requested
	o.ResumeRejected = &rejected
	o.Resumed = &resumed
	o.ResumeReason = reason
	if rejected && reason == "" {
		o.ResumeReason = "resume_rejected"
	}
	switch {
	case !requested:
		o.ResumeStatus = runoutcome.ResumeNotRequested
	case r.SessionID != "" && r.SessionID != prior:
		o.ResumeStatus = runoutcome.ResumeNewSession
		if reason == "" && fresh {
			o.ResumeReason = "fresh_session_fallback"
		}
		if o.ResumeReason == "" {
			o.ResumeReason = "session_changed"
		}
	case rejected:
		o.ResumeStatus = runoutcome.ResumeRejected
	case r.ResumeConfirmed && r.SessionID == prior && prior != "" && (o.WorkDirMatches == nil || *o.WorkDirMatches):
		o.ResumeStatus = runoutcome.ResumeResumed
		resumed = true
	default:
		o.ResumeStatus = runoutcome.ResumeUnknown
		o.ResumeRejected = nil
		o.Resumed = nil
	}
}

// No observed tool call is insufficient when the stream was lost. Require
// a refusal before execution or native evidence covering the whole turn.
func FreshSafe(r agent.Result) bool {
	return r.ResumeRejected || r.ResumeRejectedTransient || r.NoToolCallsStarted
}
