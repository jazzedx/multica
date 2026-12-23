package daemon

import (
	"testing"
	"time"
)

func at(ms int64) time.Time { return time.Unix(0, ms*int64(time.Millisecond)) }

// The recorder must retain every marked sample so the daemon can report the
// same boundary timings it already logs, without a second measurement path.
func TestTaskPhaseRecorderRetainsSamples(t *testing.T) {
	times := []time.Time{at(0), at(20), at(55)}
	recorder := newTaskPhaseRecorder(testTaskPhaseLogger(), func() time.Time {
		now := times[0]
		times = times[1:]
		return now
	})
	recorder.Mark(taskPhaseClaimed)
	recorder.Mark(taskPhasePrepareStarted)
	// A duplicate mark is not a sample and must not appear in the report.
	recorder.Mark(taskPhasePrepareStarted)

	samples := recorder.Samples()
	if len(samples) != 2 {
		t.Fatalf("samples = %+v, want 2 (a duplicate mark is not a sample)", samples)
	}
	if samples[0].Phase != taskPhaseClaimed || samples[1].Phase != taskPhasePrepareStarted {
		t.Fatalf("sample phases = %+v, want claim order preserved", samples)
	}
	if samples[1].TotalElapsed != 55*time.Millisecond {
		t.Fatalf("second sample total = %v, want 55ms", samples[1].TotalElapsed)
	}
}

func TestTaskPhaseRecorderSamplesAreACopy(t *testing.T) {
	recorder := newTaskPhaseRecorder(testTaskPhaseLogger(), func() time.Time { return at(0) })
	recorder.Mark(taskPhaseClaimed)

	samples := recorder.Samples()
	samples[0].Phase = taskPhaseFinished
	if again := recorder.Samples(); again[0].Phase != taskPhaseClaimed {
		t.Fatalf("mutating the returned slice changed the recorder: %+v", again)
	}
}

func TestTaskPhaseRecorderNilSamples(t *testing.T) {
	var recorder *taskPhaseRecorder
	if samples := recorder.Samples(); len(samples) != 0 {
		t.Fatalf("samples = %+v, want none from a nil recorder", samples)
	}
}

// The wire shape is what the server stores, so the reported millisecond fields
// must be the recorder's own measurements.
func TestTaskPhaseTimingEntriesCarryMeasuredMilliseconds(t *testing.T) {
	times := []time.Time{at(0), at(20), at(55)}
	recorder := newTaskPhaseRecorder(testTaskPhaseLogger(), func() time.Time {
		now := times[0]
		times = times[1:]
		return now
	})
	recorder.Mark(taskPhaseClaimed)
	recorder.Mark(taskPhasePrepareStarted)

	entries := taskPhaseTimingEntries(recorder.Samples())
	if len(entries) != 2 {
		t.Fatalf("entries = %+v, want 2", entries)
	}
	want := []TaskPhaseTimingEntry{
		{Phase: "claimed", PhaseElapsedMs: 20, TotalElapsedMs: 20},
		{Phase: "prepare_started", PhaseElapsedMs: 35, TotalElapsedMs: 55},
	}
	for i, entry := range entries {
		if entry != want[i] {
			t.Fatalf("entry %d = %+v, want %+v", i, entry, want[i])
		}
	}
}

// The phases a run reports must stay in a stable order for the board to compare
// two runs row by row.
func TestTaskPhaseTimingEntriesUseStablePhaseOrder(t *testing.T) {
	samples := []taskPhaseSample{
		{Phase: taskPhaseFinished, PhaseElapsed: time.Second, TotalElapsed: 9 * time.Second},
		{Phase: taskPhaseClaimed, PhaseElapsed: time.Second, TotalElapsed: time.Second},
	}
	entries := taskPhaseTimingEntries(samples)
	if entries[0].Phase != "claimed" || entries[1].Phase != "finished" {
		t.Fatalf("entries = %+v, want claimed before finished", entries)
	}
}
