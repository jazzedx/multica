package runmetrics

import (
	"regexp"
	"strings"

	"github.com/multica-ai/multica/server/pkg/redact"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

var (
	codePattern      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`)
	namePattern      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$`)
	sensitivePattern = regexp.MustCompile(`(?i)(secret|password|authorization|bearer|api[_-]?key|access[_-]?token|session[_-]?id|sk-|gh[pousr]_|glpat-|://|\.\.)`)
)

func safe(value string, pattern *regexp.Regexp) string {
	value = strings.TrimSpace(value)
	if !pattern.MatchString(value) || sensitivePattern.MatchString(value) || redact.Text(value) != value {
		return ""
	}
	return value
}

func count(n *int64) *int64 {
	// Integers above the JSON safe range cannot round-trip through a client.
	if n == nil || *n < 0 || *n > 1<<53-1 {
		return nil
	}
	return n
}

// Clean returns a detached projection. Raw session handles are for the
// daemon's private resume channel only. Claims about parent, runtime and
// retry authority are discarded and must be supplied by the server.
func Clean(in *runoutcome.Outcome, details bool) *runoutcome.Outcome {
	if in == nil {
		return nil
	}
	o := *in
	o.RequestedSessionID, o.ActualSessionID = "", ""
	o.ParentRunID, o.RuntimeID, o.RelationKind = "", "", ""
	o.RetryAllowed = nil
	o.StopReasonSource = oneOf(o.StopReasonSource, "dsh", "pi", "claude", "codex", "acp")
	o.StopReason = safe(o.StopReason, codePattern)
	if o.StopReason == "" && strings.TrimSpace(in.StopReason) != "" {
		o.StopReason = "unknown"
	}
	o.StopReasonClass = ""
	o.ResumeStatus = runoutcome.ResumeStatus(oneOf(string(o.ResumeStatus), "resumed", "rejected", "new_session", "unknown", "not_requested"))
	o.ResumeReason = oneOf(o.ResumeReason, "identity_changed", "configuration_changed", "role_changed", "permission_changed", "working_directory_changed", "session_unavailable", "session_changed", "fresh_session_fallback", "resume_rejected")
	o.Model = safe(o.Model, namePattern)
	o.ReportedModel = safe(o.ReportedModel, namePattern)
	o.TurnID = safe(o.TurnID, codePattern)
	if o.TurnID == in.ActualSessionID || o.TurnID == in.RequestedSessionID {
		o.TurnID = ""
	}
	o.LimitSource = oneOf(o.LimitSource, "adapter", "runtime", "provider", "gateway", "config", "model", "model_service")
	o.RequestedMaxOutputTokens = count(o.RequestedMaxOutputTokens)
	o.SentMaxOutputTokens = count(o.SentMaxOutputTokens)
	o.EffectiveMaxOutputTokens = count(o.EffectiveMaxOutputTokens)
	if o.EffectiveMaxOutputTokens == nil {
		o.LimitSource = ""
	}
	o.LastTurnOutputTokens = count(o.LastTurnOutputTokens)
	o.RunOutputTokens = count(o.RunOutputTokens)
	o.ContextWindowTokens = count(o.ContextWindowTokens)
	o.UsageBasis = oneOf(o.UsageBasis, "turn", "run")
	o.ReasoningTokens = count(o.ReasoningTokens)
	o.VisibleOutputTokens = count(o.VisibleOutputTokens)
	if o.UsageBasis == "" {
		o.ReasoningTokens, o.VisibleOutputTokens = nil, nil
	}
	o.Diagnostics = CleanDiagnostics(o.Diagnostics, details)
	return &o
}

func Capped(o *runoutcome.Outcome) bool {
	return o != nil && OutputLimit(o.StopReason, o.StopReasonSource)
}

// Normalize keeps protocol states distinct from the observed provider code.
// The server's cancellation decision takes precedence over a racing frame.
func Normalize(in *runoutcome.Outcome, status, message, failure string, details bool) *runoutcome.Outcome {
	o := Clean(in, details)
	if o == nil {
		return nil
	}
	raw := strings.ToLower(o.StopReason)
	switch {
	case status == "cancelled" || status == "canceled" || status == "aborted" || failure == "cancelled":
		o.StopReasonClass = runoutcome.ClassCancelled
	case status == "timeout" || status == "interrupted" || failure == "timeout" || failure == "idle_watchdog":
		o.StopReasonClass = runoutcome.ClassInterrupted
	case Capped(o):
		o.StopReasonClass = runoutcome.ClassOutputLimit
		denied := false
		o.RetryAllowed = &denied
	case raw == "length":
		o.StopReasonClass = runoutcome.ClassUnknown
	case failure == "agent_error.context_overflow" || raw == "context_overflow" || raw == "context_length_exceeded" || raw == "context_window_limit":
		o.StopReasonClass = runoutcome.ClassError
	default:
		o.StopReasonClass = runoutcome.Classify(raw, status, message)
	}
	return o
}

// Alarm returns a safe error to logs and callbacks without changing the
// underlying typed error used for local failure and cancellation decisions.
func Alarm(o *runoutcome.Outcome, fallback string) string {
	if o != nil && o.Diagnostics != nil {
		return DiagnosticSummary(o.Diagnostics, "")
	}
	return redact.Text(fallback)
}

func Partial(o *runoutcome.Outcome, output string) string {
	if !Capped(o) {
		return ""
	}
	return redact.Prose(strings.ReplaceAll(output, "\x00", ""))
}
