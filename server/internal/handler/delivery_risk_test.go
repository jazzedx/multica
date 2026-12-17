package handler

import "testing"

// TestWorkloadPriorityWeight pins the contribution-score weights the board
// and the weekly report both display. Changing a weight is a visible product
// change, so it should fail here first.
func TestWorkloadPriorityWeight(t *testing.T) {
	cases := map[string]int64{
		"urgent":  5,
		"high":    4,
		"medium":  3,
		"low":     2,
		"none":    1,
		"unknown": 1,
		"":        1,
	}
	for priority, want := range cases {
		if got := workloadPriorityWeight(priority); got != want {
			t.Errorf("workloadPriorityWeight(%q) = %d, want %d", priority, got, want)
		}
	}
}
