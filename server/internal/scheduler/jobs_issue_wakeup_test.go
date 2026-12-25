package scheduler

import (
	"context"
	"errors"
	"testing"
)

type fakeWakeups struct {
	ticks, sweeps int
	sweepErr      error
}

func (f *fakeWakeups) Tick(context.Context) error { f.ticks++; return nil }

func (f *fakeWakeups) SweepOrphans(context.Context) error { f.sweeps++; return f.sweepErr }

// A failing orphan sweep belongs to its own job: dispatch must not report it,
// and dispatch must not run it.
func TestIssueWakeupOrphanSweepIsItsOwnJob(t *testing.T) {
	f := &fakeWakeups{sweepErr: errors.New("lock timeout")}
	dispatch, sweep := IssueWakeupJob(f), IssueWakeupOrphanSweepJob(f)
	for _, job := range []JobSpec{dispatch, sweep} {
		if err := job.validate(); err != nil {
			t.Fatalf("%s: validate: %v", job.Name, err)
		}
	}
	if dispatch.Name == sweep.Name {
		t.Fatal("jobs share a name")
	}
	if _, err := dispatch.Handler(t.Context(), HandlerInput{}); err != nil || f.ticks != 1 || f.sweeps != 0 {
		t.Fatalf("dispatch: err=%v ticks=%d sweeps=%d", err, f.ticks, f.sweeps)
	}
	if _, err := sweep.Handler(t.Context(), HandlerInput{}); err == nil || f.sweeps != 1 {
		t.Fatalf("sweep: err=%v sweeps=%d", err, f.sweeps)
	}
}
