// Package runmetrics collects explicit runtime facts without interpreting
// absent counters, context windows or configuration values as output limits.
package runmetrics

import (
	"math"
	"strings"

	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

type Evidence struct {
	runoutcome.Measurements
	EffectiveMaxOutputTokens *int64 `json:"effective_max_output_tokens,omitempty"`
	LimitSource              string `json:"limit_source,omitempty"`
	// Filled by the local adapter, never read from a provider frame.
	Source string `json:"-"`
}

func (e Evidence) Apply(o *runoutcome.Outcome) {
	o.Measurements = e.Measurements
	o.EffectiveMaxOutputTokens = e.EffectiveMaxOutputTokens
	o.LimitSource = e.LimitSource
	o.StopReasonSource = e.Source
}

// OutputLimit deliberately requires provenance for the ambiguous "length".
func OutputLimit(reason, source string) bool {
	if strings.EqualFold(strings.TrimSpace(reason), "length") && source != "dsh" && source != "pi" {
		return false
	}
	return runoutcome.Classify(reason, "", "") == runoutcome.ClassOutputLimit
}

const LimitMessage = "The model reached its output length limit. The run is incomplete."

func StopFailure(source, reason, previous string) string {
	if previous == "" && OutputLimit(reason, source) {
		return LimitMessage
	}
	return previous
}

func Codex(turnID string) Evidence {
	return Evidence{Source: "codex", Measurements: runoutcome.Measurements{TurnID: turnID}}
}

// TurnUsage is a per-run collector. A DSH usage frame describes one model
// invocation by default. Explicit cumulative frames replace the previous
// total. A repeated invocation must not count twice, even when replayed
// after a newer turn.
type TurnUsage struct {
	calls            map[string]struct{}
	last             Evidence
	lastOutput       *int64
	total            int64
	seen, incomplete bool
}

func (s *TurnUsage) Observe(e Evidence, model, callID string, output *int64) (int64, bool) {
	if callID == "" {
		callID = e.TurnID
	}
	if callID != "" {
		if s.calls == nil {
			s.calls = make(map[string]struct{})
		}
		if _, ok := s.calls[callID]; ok {
			return 0, false
		}
		s.calls[callID] = struct{}{}
	}
	if e.ReportedModel == "" {
		e.ReportedModel = model
	}
	s.last, s.lastOutput = e, nil
	if output == nil || *output < 0 {
		s.incomplete = true
		return 0, true
	}
	s.seen = true
	switch e.UsageBasis {
	case "run":
		if *output < s.total {
			s.incomplete = true
			return 0, false
		}
		delta := *output - s.total
		s.total, s.incomplete = *output, false
		return delta, true
	case "", "turn":
		s.lastOutput = output
		if *output > math.MaxInt64-s.total {
			s.incomplete = true
			return 0, false
		}
		s.total += *output
		return *output, true
	default:
		s.incomplete = true
		return 0, true
	}
}

// Finish never attributes the previous turn's usage to a different final
// turn. The result can carry limits independently of any usage frame.
func (s *TurnUsage) Finish(end Evidence, model string) (Evidence, *int64, *int64) {
	end.Source = "dsh"
	if end.ReportedModel == "" {
		end.ReportedModel = model
	}
	if end.TurnID != "" && s.last.TurnID != end.TurnID {
		return end, nil, nil
	}
	if end.TurnID == "" {
		end.TurnID = s.last.TurnID
	}
	if end.ReportedModel == "" {
		end.ReportedModel = s.last.ReportedModel
	}
	if end.RequestedMaxOutputTokens == nil {
		end.RequestedMaxOutputTokens = s.last.RequestedMaxOutputTokens
	}
	if end.SentMaxOutputTokens == nil {
		end.SentMaxOutputTokens = s.last.SentMaxOutputTokens
	}
	if end.ContextWindowTokens == nil {
		end.ContextWindowTokens = s.last.ContextWindowTokens
	}
	if end.EffectiveMaxOutputTokens == nil {
		end.EffectiveMaxOutputTokens = s.last.EffectiveMaxOutputTokens
		end.LimitSource = s.last.LimitSource
	}
	if end.ReasoningTokens == nil && end.VisibleOutputTokens == nil && end.UsageBasis == "" {
		end.ReasoningTokens, end.VisibleOutputTokens, end.UsageBasis = s.last.ReasoningTokens, s.last.VisibleOutputTokens, s.last.UsageBasis
	}
	if !s.seen || s.incomplete {
		return end, s.lastOutput, nil
	}
	total := s.total
	return end, s.lastOutput, &total
}

func Claude(e Evidence, model string) Evidence {
	e.Source = "claude"
	if e.ReportedModel == "" {
		e.ReportedModel = model
	}
	return e
}

// Gate is also used on the daemon's common adapter boundary. A backend
// which omits its own handling cannot report a capped draft as success.
func Gate(status, message, reason, source string) (string, string) {
	if (status == "completed" || status == "failed") && OutputLimit(reason, source) {
		return "failed", LimitMessage
	}
	return status, message
}
