// Package runoutcome describes how a run ended in a form every layer can
// carry: the raw stop reason a model runtime reported for its last turn, a
// unified classification of that reason, and the outcome of the session resume
// attempt. It is persisted on the task row and echoed by the run APIs, the
// terminal task events and the CLI so the stop reason is not lost between the
// adapter and the surfaces a person reads.
package runoutcome

import "strings"

// Class is the unified classification of how a run ended. It is deliberately
// coarse: the raw provider value lives alongside it in Outcome.StopReason.
type Class string

const (
	// ClassCompleted: the last turn finished its work normally.
	ClassCompleted Class = "completed"
	// ClassOutputLimit: the turn was cut off by the model's output limit
	// (max_tokens / length and equivalents).
	ClassOutputLimit Class = "output_limit"
	// ClassCancelled: the run was stopped on request (user, system cancel).
	ClassCancelled Class = "cancelled"
	// ClassInterrupted: the run ended without finishing for a reason other
	// than a normal stop or an explicit error (timeout, abort, turn budget).
	ClassInterrupted Class = "interrupted"
	// ClassError: the provider or runtime reported an explicit error.
	ClassError Class = "error"
	// ClassUnreported: the runtime did not report any stop reason.
	ClassUnreported Class = "unreported"
	// ClassUnknown: a non-empty stop reason this build does not recognize.
	// The raw value is still preserved.
	ClassUnknown Class = "unknown"
)

// ResumeStatus describes what happened to the session a run was asked to
// resume.
type ResumeStatus string

const (
	// ResumeNotRequested: the run was not asked to resume a session.
	ResumeNotRequested ResumeStatus = "not_requested"
	// ResumeResumed: the requested session was continued.
	ResumeResumed ResumeStatus = "resumed"
	// ResumeRejected: the runtime refused to continue the requested session.
	ResumeRejected ResumeStatus = "rejected"
	// ResumeNewSession: the run started a different session (for example the
	// daemon's fresh-session fallback after a rejected resume).
	ResumeNewSession ResumeStatus = "new_session"
	// ResumeUnknown: the run asked to resume but the outcome cannot be told
	// from the evidence available.
	ResumeUnknown ResumeStatus = "unknown"
)

// Outcome is the structured end-of-run description stored on
// agent_task_queue.outcome and returned by the task APIs. Pointer fields stay
// nil (JSON null) when the runtime did not report the value, so a missing
// figure is never mistaken for a reported zero.
type Outcome struct {
	// StopReason is the provider's raw end-of-turn reason, verbatim.
	StopReason string `json:"stop_reason,omitempty"`
	// StopReasonClass is the unified classification of StopReason and the
	// run's terminal status.
	StopReasonClass Class `json:"stop_reason_class,omitempty"`
	// ResumeStatus describes the session resume outcome.
	ResumeStatus ResumeStatus `json:"resume_status,omitempty"`
	// ResumeReason is the machine-readable reason a resume was rejected or
	// replaced, when known.
	ResumeReason string `json:"resume_reason,omitempty"`
	// LastTurnOutputTokens is the output token count of the run's last model
	// turn, when the runtime reported it.
	LastTurnOutputTokens *int64 `json:"last_turn_output_tokens"`
	// RunOutputTokens is the accumulated output tokens of the whole run.
	RunOutputTokens *int64 `json:"run_output_tokens"`
	// EffectiveMaxOutputTokens is the output cap the runtime or model service
	// actually enforced, when known.
	EffectiveMaxOutputTokens *int64 `json:"effective_max_output_tokens"`
	// LimitSource names where EffectiveMaxOutputTokens came from
	// (runtime, adapter, provider, config, …).
	LimitSource string `json:"limit_source,omitempty"`
}

// Classify maps a raw provider stop reason plus the run's terminal status and
// error text to the unified class. The raw value always wins when present: an
// explicit max_tokens stays an output limit even if the status was recorded as
// failed. A missing raw reason is classified from the status when that status
// is itself unambiguous, and is otherwise reported as unreported — never
// silently completed.
func Classify(raw, status, errorText string) Class {
	raw = strings.TrimSpace(raw)
	if raw != "" {
		if class, ok := classifyRaw(raw); ok {
			return class
		}
		return ClassUnknown
	}
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "cancelled", "canceled", "aborted":
		return ClassCancelled
	case "timeout", "interrupted":
		return ClassInterrupted
	case "failed", "blocked":
		if strings.TrimSpace(errorText) != "" {
			return ClassError
		}
		return ClassUnreported
	}
	return ClassUnreported
}

func classifyRaw(raw string) (Class, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "end_turn", "end-turn", "stop", "stop_sequence", "completed", "complete", "success", "tool_use":
		return ClassCompleted, true
	case "max_tokens", "max-tokens", "max_output_tokens", "max-output-tokens", "length", "output_limit", "model_max_length":
		return ClassOutputLimit, true
	case "cancelled", "canceled", "user_cancelled", "user_canceled":
		return ClassCancelled, true
	case "interrupted", "timeout", "timed_out", "aborted", "max_turn_requests", "max_turns", "turn_limit":
		return ClassInterrupted, true
	case "refusal", "error", "failed", "content_filter", "safety":
		return ClassError, true
	}
	return "", false
}

// FillClass sets StopReasonClass when it is empty, using the given terminal
// status and error text. It never overwrites a class already recorded.
func (o *Outcome) FillClass(status, errorText string) {
	if o == nil || o.StopReasonClass != "" {
		return
	}
	o.StopReasonClass = Classify(o.StopReason, status, errorText)
}

// Normalize fills a missing StopReasonClass and leaves a nil outcome nil.
func Normalize(o *Outcome, status, errorText string) *Outcome {
	if o == nil {
		return nil
	}
	o.FillClass(status, errorText)
	return o
}
