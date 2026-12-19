package daemon

import (
	"context"
	"testing"
	"testing/synctest"
	"time"
)

func TestPollCodexRolloutBoundedChecks(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 8*time.Hour)
		defer cancel()
		checks := 0
		found := pollCodexRollout(ctx, func() bool {
			checks++
			return false
		})
		if found || ctx.Err() == nil {
			t.Fatal("missing rollout must be checked until the task ends")
		}
		t.Logf("missing rollout checks in eight hours: %d", checks)
		if checks > 14500 {
			t.Errorf("expected polling to slow down after startup, got %d checks", checks)
		}
	})
}

func TestPollCodexRolloutDetectsEarlyAndLateWrites(t *testing.T) {
	for _, delay := range []time.Duration{75 * time.Millisecond, 5 * time.Hour} {
		t.Run(delay.String(), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithTimeout(t.Context(), delay+time.Minute)
				defer cancel()
				start := time.Now()
				found := pollCodexRollout(ctx, func() bool { return time.Since(start) >= delay })
				maxLag := 2 * time.Second
				if delay < time.Second {
					maxLag = codexRolloutPollInterval
				}
				if !found || time.Since(start) > delay+maxLag {
					t.Fatalf("rollout appeared after %v, found=%t at %v", delay, found, time.Since(start))
				}
			})
		})
	}
}

func TestPollCodexRolloutRechecksAtTaskEnd(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const duration = 10*time.Minute + time.Millisecond
		start := time.Now()
		ctx, cancel := context.WithTimeout(t.Context(), duration)
		defer cancel()
		if !pollCodexRollout(ctx, func() bool { return ctx.Err() != nil }) {
			t.Fatal("missed rollout written at task completion")
		}
		if time.Since(start) != duration {
			t.Fatal("task completion should interrupt the backoff")
		}
	})
}
