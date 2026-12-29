package welink

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// Frequency is a policy's dedupe setting: {"dedupe_window":"2h"} or
// {"dedupe_window":"once"}. "once" suppresses any repeat for the same event
// reference and recipient; a duration suppresses repeats inside the window.
type Frequency struct {
	DedupeWindow string `json:"dedupe_window,omitempty"`
}

const (
	// DedupeWindowOnce means one notification per event reference (issue) and
	// recipient, regardless of how much time has passed.
	DedupeWindowOnce = "once"
)

// ParseFrequency decodes the stored frequency JSON. Empty or null input is an
// empty frequency (the event default applies).
func ParseFrequency(raw []byte) (Frequency, error) {
	freq := Frequency{}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return freq, nil
	}
	if err := json.Unmarshal(raw, &freq); err != nil {
		return Frequency{}, fmt.Errorf("weLink frequency: %w", err)
	}
	return freq, nil
}

// NormalizeFrequency trims and validates the dedupe window. An empty window
// becomes the event's default.
func NormalizeFrequency(event string, freq Frequency) (Frequency, error) {
	window := strings.TrimSpace(freq.DedupeWindow)
	if window == "" {
		window = DefaultFrequency(event)
	}
	if window != DedupeWindowOnce {
		d, err := time.ParseDuration(window)
		if err != nil || d <= 0 {
			return Frequency{}, fmt.Errorf("dedupe_window must be a positive duration or \"once\", got %q", freq.DedupeWindow)
		}
	}
	return Frequency{DedupeWindow: window}, nil
}

// DedupeCutoff returns the earliest created_at an existing queue row may have
// to still suppress a new row at now. once reports the "once" setting: any
// existing row suppresses, so the cutoff is the zero time. A zero window (no
// dedupe) returns now, which no existing row satisfies.
func (f Frequency) DedupeCutoff(now time.Time) (cutoff time.Time, once bool, err error) {
	window := strings.TrimSpace(f.DedupeWindow)
	if window == "" {
		return now, false, nil
	}
	if window == DedupeWindowOnce {
		return time.Time{}, true, nil
	}
	d, err := time.ParseDuration(window)
	if err != nil || d <= 0 {
		return time.Time{}, false, fmt.Errorf("invalid dedupe_window %q", f.DedupeWindow)
	}
	return now.Add(-d), false, nil
}
