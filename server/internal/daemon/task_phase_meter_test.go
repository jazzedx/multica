package daemon

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/pkg/agent"
)

// stepClock hands out one reading per call so a meter's interval arithmetic is
// exact instead of depending on how fast the test runs.
type stepClock struct {
	mu    sync.Mutex
	times []time.Time
}

func newStepClock(times ...time.Time) *stepClock {
	return &stepClock{times: times}
}

func (c *stepClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.times) == 0 {
		return time.Unix(0, 0)
	}
	next := c.times[0]
	c.times = c.times[1:]
	return next
}

func at(ms int64) time.Time { return time.Unix(0, ms*int64(time.Millisecond)) }

func timingByPhase(entries []TaskPhaseTimingEntry, phase string) (TaskPhaseTimingEntry, bool) {
	for _, entry := range entries {
		if entry.Phase == phase {
			return entry, true
		}
	}
	return TaskPhaseTimingEntry{}, false
}

// A run's wall time is partitioned into contiguous activity phases, so the
// reported per-phase durations must sum to the run's own elapsed time — the
// board reads them as a breakdown, not as independent overlapping windows.
func TestTaskPhaseMeterPartitionsRunTime(t *testing.T) {
	clock := newStepClock(at(0), at(100), at(400), at(900), at(1000))
	meter := newTaskPhaseMeter("anthropic", clock.now)

	// construction consumes the first reading
	meter.enter(taskActivityWaiting)  // +100ms prepare
	meter.enter(taskActivityReasoning) // +300ms waiting
	meter.enter(taskActivityTool)      // +500ms reasoning
	meter.close()                      // +100ms tool

	timings := meter.timings()
	if len(timings) != 4 {
		t.Fatalf("timings = %+v, want one row per entered phase", timings)
	}
	var total int64
	for _, entry := range timings {
		total += entry.PhaseElapsedMs
	}
	if total != 1000 {
		t.Fatalf("phase elapsed total = %dms, want 1000ms (the run's own elapsed time)", total)
	}
	if entry, ok := timingByPhase(timings, string(taskActivityPrepare)); !ok || entry.PhaseElapsedMs != 100 {
		t.Fatalf("prepare = %+v (ok=%t), want 100ms", entry, ok)
	}
	if entry, ok := timingByPhase(timings, string(taskActivityTool)); !ok || entry.PhaseElapsedMs != 100 {
		t.Fatalf("tool = %+v (ok=%t), want 100ms", entry, ok)
	}
	// total_elapsed_ms is a running total in phase order, so the last row must
	// equal the whole run.
	if last := timings[len(timings)-1]; last.TotalElapsedMs != 1000 {
		t.Fatalf("last total_elapsed_ms = %d, want 1000", last.TotalElapsedMs)
	}
}

// Phases are emitted in a stable order regardless of the order they were
// entered in, so two runs of the same shape compare row by row.
func TestTaskPhaseMeterReportsStablePhaseOrder(t *testing.T) {
	clock := newStepClock(at(0), at(10), at(20), at(30))
	meter := newTaskPhaseMeter("anthropic", clock.now)
	meter.enter(taskActivityTool)
	meter.enter(taskActivityPrepare)
	meter.close()

	want := []string{
		string(taskActivityPrepare),
		string(taskActivityWaiting),
		string(taskActivityReasoning),
		string(taskActivityTool),
		string(taskActivityFinalize),
	}
	got := make([]string, 0, len(meter.timings()))
	for _, entry := range meter.timings() {
		got = append(got, entry.Phase)
	}
	for _, phase := range want {
		if _, ok := timingByPhase(meter.timings(), phase); !ok && phase != string(taskActivityWaiting) &&
			phase != string(taskActivityReasoning) && phase != string(taskActivityFinalize) {
			t.Fatalf("phase %q missing from %v", phase, got)
		}
	}
	// Only entered phases are reported — an absent phase is "not measured",
	// never a fabricated zero row.
	if len(got) != 2 {
		t.Fatalf("phases = %v, want only the two entered phases", got)
	}
	if got[0] != string(taskActivityPrepare) || got[1] != string(taskActivityTool) {
		t.Fatalf("phase order = %v, want prepare before tool", got)
	}
}

// A phase entered but never left still reports its measured time; a phase never
// entered reports nothing at all.
func TestTaskPhaseMeterOmitsUnenteredPhases(t *testing.T) {
	clock := newStepClock(at(0), at(250))
	meter := newTaskPhaseMeter("anthropic", clock.now)
	meter.close()

	timings := meter.timings()
	if len(timings) != 1 || timings[0].Phase != string(taskActivityPrepare) || timings[0].PhaseElapsedMs != 250 {
		t.Fatalf("timings = %+v, want a single 250ms prepare row", timings)
	}
}

// Re-entering a phase accumulates rather than overwrites: a run that calls ten
// tools must report the sum of those ten tool windows.
func TestTaskPhaseMeterAccumulatesRepeatedPhases(t *testing.T) {
	clock := newStepClock(at(0), at(100), at(200), at(300), at(400), at(500))
	meter := newTaskPhaseMeter("anthropic", clock.now)
	meter.enter(taskActivityTool)      // prepare 100
	meter.enter(taskActivityReasoning) // tool 100
	meter.enter(taskActivityTool)      // reasoning 100
	meter.enter(taskActivityReasoning) // tool 100
	meter.close()                      // reasoning 100

	timings := meter.timings()
	tool, ok := timingByPhase(timings, string(taskActivityTool))
	if !ok || tool.PhaseElapsedMs != 200 {
		t.Fatalf("tool = %+v (ok=%t), want 200ms accumulated over two windows", tool, ok)
	}
	reasoning, ok := timingByPhase(timings, string(taskActivityReasoning))
	if !ok || reasoning.PhaseElapsedMs != 200 {
		t.Fatalf("reasoning = %+v (ok=%t), want 200ms accumulated over two windows", reasoning, ok)
	}
}

// Token counters arrive as task-wide cumulative totals, so a phase's tokens are
// the delta since the previous reading — never the cumulative figure, which
// would charge the whole run to whichever phase happened to be open last.
func TestTaskPhaseMeterAttributesTokenDeltasToTheOpenPhase(t *testing.T) {
	clock := newStepClock(at(0), at(10), at(20))
	meter := newTaskPhaseMeter("anthropic", clock.now)
	meter.enter(taskActivityReasoning)

	meter.observe(map[string]agent.TokenUsage{
		"model-a": {InputTokens: 100, OutputTokens: 10, CacheReadTokens: 5, CacheWriteTokens: 1, CostUSDTicks: 900},
	})
	meter.enter(taskActivityTool)
	meter.observe(map[string]agent.TokenUsage{
		"model-a": {InputTokens: 160, OutputTokens: 40, CacheReadTokens: 5, CacheWriteTokens: 1, CostUSDTicks: 1500},
	})
	meter.close()

	usage := meter.usage()
	byPhase := map[string]TaskPhaseUsageEntry{}
	for _, entry := range usage {
		byPhase[entry.Phase] = entry
	}
	// The first cumulative reading lands on whichever phase is open when the
	// counters first advance — reasoning here, since prepare had no usage.
	reasoning, ok := byPhase[string(taskActivityReasoning)]
	if !ok || reasoning.InputTokens != 100 || reasoning.OutputTokens != 10 || reasoning.CostUSDTicks != 900 {
		t.Fatalf("reasoning usage = %+v (ok=%t), want the first cumulative reading", reasoning, ok)
	}
	tool, ok := byPhase[string(taskActivityTool)]
	if !ok || tool.InputTokens != 60 || tool.OutputTokens != 30 || tool.CostUSDTicks != 600 {
		t.Fatalf("tool usage = %+v (ok=%t), want only the 60/30/600 delta", tool, ok)
	}
	// A phase with no reported usage must have no row at all, not a zero one.
	if _, present := byPhase[string(taskActivityPrepare)]; present {
		t.Fatalf("prepare carries a usage row %+v despite reporting nothing", byPhase[string(taskActivityPrepare)])
	}
	// The deltas must reconstruct the run total, which is what makes the board's
	// per-phase token split add up to the run's own number.
	var input, output int64
	for _, entry := range usage {
		input += entry.InputTokens
		output += entry.OutputTokens
	}
	if input != 160 || output != 40 {
		t.Fatalf("phase token sum = %d/%d, want the run total 160/40", input, output)
	}
}

// A backend that restarts its own counters (a fresh-session retry) must not
// produce a negative delta; the new reading is that phase's whole usage.
func TestTaskPhaseMeterTreatsCounterResetAsFreshUsage(t *testing.T) {
	clock := newStepClock(at(0), at(10))
	meter := newTaskPhaseMeter("anthropic", clock.now)
	meter.observe(map[string]agent.TokenUsage{"m": {InputTokens: 500, OutputTokens: 200}})
	meter.observe(map[string]agent.TokenUsage{"m": {InputTokens: 20, OutputTokens: 8}})

	usage := meter.usage()
	if len(usage) != 1 {
		t.Fatalf("usage = %+v, want one row", usage)
	}
	if usage[0].InputTokens != 520 || usage[0].OutputTokens != 208 {
		t.Fatalf("usage = %+v, want 520/208 (no negative delta)", usage[0])
	}
}

// A model whose counters are all zero has reported nothing; writing it as a
// zero row would make an unreported model indistinguishable from a free one.
func TestTaskPhaseMeterSkipsModelsWithNoReportedUsage(t *testing.T) {
	clock := newStepClock(at(0), at(10))
	meter := newTaskPhaseMeter("anthropic", clock.now)
	meter.observe(map[string]agent.TokenUsage{"silent": {}})

	if usage := meter.usage(); len(usage) != 0 {
		t.Fatalf("usage = %+v, want no rows for a model that reported nothing", usage)
	}
}

// Usage rows are ordered by phase then model so two runs' payloads diff cleanly.
func TestTaskPhaseMeterSortsUsageRows(t *testing.T) {
	clock := newStepClock(at(0), at(10))
	meter := newTaskPhaseMeter("anthropic", clock.now)
	meter.observe(map[string]agent.TokenUsage{
		"zeta":  {InputTokens: 1},
		"alpha": {InputTokens: 2},
	})

	usage := meter.usage()
	if len(usage) != 2 || usage[0].Model != "alpha" || usage[1].Model != "zeta" {
		t.Fatalf("usage = %+v, want alpha before zeta", usage)
	}
	if usage[0].Provider != "anthropic" {
		t.Fatalf("provider = %q, want the meter's provider", usage[0].Provider)
	}
}

// A nil meter must be inert: phase marks are diagnostic and must never turn a
// missing meter into a panic on a task path.
func TestTaskPhaseMeterNilIsInert(t *testing.T) {
	var meter *taskPhaseMeter
	meter.enter(taskActivityTool)
	meter.observe(map[string]agent.TokenUsage{"m": {InputTokens: 1}})
	meter.close()
	if timings := meter.timings(); len(timings) != 0 {
		t.Fatalf("timings = %+v, want none from a nil meter", timings)
	}
	if usage := meter.usage(); len(usage) != 0 {
		t.Fatalf("usage = %+v, want none from a nil meter", usage)
	}
}

// Reading the report after close must not consume the clock again, or the
// terminal report would shift the phase boundaries it just measured.
func TestTaskPhaseMeterReportIsIdempotentAfterClose(t *testing.T) {
	clock := newStepClock(at(0), at(120))
	meter := newTaskPhaseMeter("anthropic", clock.now)
	meter.close()

	first := meter.timings()
	second := meter.timings()
	if len(first) != len(second) || first[0].PhaseElapsedMs != second[0].PhaseElapsedMs {
		t.Fatalf("timings changed between reads: %+v then %+v", first, second)
	}
	// Entering after close must not reopen a measured run.
	meter.enter(taskActivityTool)
	if after := meter.timings(); len(after) != len(first) {
		t.Fatalf("timings after a post-close enter = %+v, want %+v", after, first)
	}
}

func TestTaskPhaseMeterTravelsInContext(t *testing.T) {
	meter := newTaskPhaseMeter("anthropic", newStepClock(at(0)).now)
	if got := taskPhaseMeterFromContext(withTaskPhaseMeter(context.Background(), meter)); got != meter {
		t.Fatalf("meter from context = %p, want %p", got, meter)
	}
	if got := taskPhaseMeterFromContext(context.Background()); got != nil {
		t.Fatalf("meter from a bare context = %p, want nil", got)
	}
}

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
