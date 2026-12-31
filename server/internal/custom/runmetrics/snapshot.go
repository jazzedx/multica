package runmetrics

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
)

// Snapshot is captured under the existing adapter usage lock, before a
// warm process can be re-acquired. The adapter owns cumulative accounting.
type Snapshot struct {
	Evidence    Evidence
	Last, Total *int64
}

func (s *Snapshot) Reset() { *s = Snapshot{} }

func explicit(raw any) *int64 {
	var value int64
	switch v := raw.(type) {
	case int64:
		value = v
	case int:
		value = int64(v)
	case float64:
		if v != math.Trunc(v) || v > 1<<53-1 {
			return nil
		}
		value = int64(v)
	case json.Number:
		n, err := v.Int64()
		if err != nil {
			return nil
		}
		value = n
	default:
		return nil
	}
	return count(&value)
}

func (s *Snapshot) ObserveCodex(turn string, usage, last map[string]any, total int64) {
	s.Evidence = Codex(turn)
	s.Evidence.ContextWindowTokens = explicit(usage["modelContextWindow"])
	s.Evidence.ReasoningTokens = explicit(last["reasoningOutputTokens"])
	s.Evidence.VisibleOutputTokens = explicit(last["visibleOutputTokens"])
	s.Evidence.UsageBasis = "turn"
	s.Last = explicit(last["outputTokens"])
	if s.Last != nil {
		s.Total = count(&total)
	} else {
		s.Total = nil
	}
}

// TotalReported uses only the already de-duplicated adapter totals. Old
// adapters encode both missing values and zero as 0, so an ambiguous zero
// cannot be published as an observation.
func TotalReported[T any](byModel map[string]T, get func(T) int64) *int64 {
	var total int64
	for _, v := range byModel {
		n := get(v)
		if n <= 0 || n > math.MaxInt64-total {
			return nil
		}
		total += n
	}
	if total == 0 {
		return nil
	}
	return count(&total)
}

func VisibleDraft(output, reason string, failed bool, reported, last string) string {
	if !OutputLimit(reason, "claude") || failed || output != "" {
		return output
	}
	if reported != "" {
		return reported
	}
	return last
}

// CLIUsage renders only measured values. Zero is a measurement, a dash is
// unknown. No hidden reasoning is reconstructed or printed.
func CLIUsage(row map[string]any) string {
	m, _ := row["outcome"].(map[string]any)
	value := func(key string) string {
		if n := explicit(m[key]); n != nil {
			return strconv.FormatInt(*n, 10)
		}
		return "-"
	}
	return value("last_turn_output_tokens") + "/" + value("run_output_tokens") + "/" + value("effective_max_output_tokens")
}

// ClaudeLimits uses only the numeric setting and the environment of the
// process that actually executed this turn. The latter may differ on a
// warm process. Neither is proof of the cap enforced by the model.
func ClaudeLimits(e Evidence, configured map[string]string, launched []string) Evidence {
	const key = "CLAUDE_CODE_MAX_OUTPUT_TOKENS"
	if n, err := strconv.ParseInt(configured[key], 10, 64); err == nil && n > 0 {
		e.RequestedMaxOutputTokens = count(&n)
	}
	for i := len(launched) - 1; i >= 0; i-- {
		if value, ok := strings.CutPrefix(launched[i], key+"="); ok {
			if n, err := strconv.ParseInt(value, 10, 64); err == nil && n > 0 {
				e.SentMaxOutputTokens = count(&n)
			}
			break
		}
	}
	return e
}
