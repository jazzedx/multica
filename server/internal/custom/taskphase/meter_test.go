package taskphase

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

func timingByPhase(entries []TimingEntry, phase string) (TimingEntry, bool) {
	for _, entry := range entries {
		if entry.Phase == phase {
			return entry, true
		}
	}
	return TimingEntry{}, false
}

// A run's wall time is partitioned into contiguous activity phases, so the
// reported per-phase durations must sum to the run's own elapsed time — the
// board reads them as a breakdown, not as independent overlapping windows.
func TestMeterPartitionsRunTime(t *testing.T) {
	clock := newStepClock(at(0), at(100), at(400), at(900), at(1000))
	meter := NewMeter("anthropic", clock.now)

	// construction consumes the first reading
	meter.Enter(ActivityWaiting)   // +100ms prepare
	meter.Enter(ActivityReasoning) // +300ms waiting
	meter.Enter(ActivityTool)      // +500ms reasoning
	meter.Close()                  // +100ms tool

	timings := meter.Timings()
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
	if entry, ok := timingByPhase(timings, string(ActivityPrepare)); !ok || entry.PhaseElapsedMs != 100 {
		t.Fatalf("prepare = %+v (ok=%t), want 100ms", entry, ok)
	}
	if entry, ok := timingByPhase(timings, string(ActivityTool)); !ok || entry.PhaseElapsedMs != 100 {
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
func TestMeterReportsStablePhaseOrder(t *testing.T) {
	clock := newStepClock(at(0), at(10), at(20), at(30))
	meter := NewMeter("anthropic", clock.now)
	meter.Enter(ActivityTool)
	meter.Enter(ActivityPrepare)
	meter.Close()

	got := make([]string, 0, len(meter.Timings()))
	for _, entry := range meter.Timings() {
		got = append(got, entry.Phase)
	}
	// Only entered phases are reported — an absent phase is "not measured",
	// never a fabricated zero row.
	if len(got) != 2 {
		t.Fatalf("phases = %v, want only the two entered phases", got)
	}
	if got[0] != string(ActivityPrepare) || got[1] != string(ActivityTool) {
		t.Fatalf("phase order = %v, want prepare before tool", got)
	}
}

// A phase entered but never left still reports its measured time; a phase never
// entered reports nothing at all.
func TestMeterOmitsUnenteredPhases(t *testing.T) {
	clock := newStepClock(at(0), at(250))
	meter := NewMeter("anthropic", clock.now)
	meter.Close()

	timings := meter.Timings()
	if len(timings) != 1 || timings[0].Phase != string(ActivityPrepare) || timings[0].PhaseElapsedMs != 250 {
		t.Fatalf("timings = %+v, want a single 250ms prepare row", timings)
	}
}

// Re-entering a phase accumulates rather than overwrites: a run that calls ten
// tools must report the sum of those ten tool windows.
func TestMeterAccumulatesRepeatedPhases(t *testing.T) {
	clock := newStepClock(at(0), at(100), at(200), at(300), at(400), at(500))
	meter := NewMeter("anthropic", clock.now)
	meter.Enter(ActivityTool)      // prepare 100
	meter.Enter(ActivityReasoning) // tool 100
	meter.Enter(ActivityTool)      // reasoning 100
	meter.Enter(ActivityReasoning) // tool 100
	meter.Close()                  // reasoning 100

	timings := meter.Timings()
	tool, ok := timingByPhase(timings, string(ActivityTool))
	if !ok || tool.PhaseElapsedMs != 200 {
		t.Fatalf("tool = %+v (ok=%t), want 200ms accumulated over two windows", tool, ok)
	}
	reasoning, ok := timingByPhase(timings, string(ActivityReasoning))
	if !ok || reasoning.PhaseElapsedMs != 200 {
		t.Fatalf("reasoning = %+v (ok=%t), want 200ms accumulated over two windows", reasoning, ok)
	}
}

// Token counters arrive as task-wide cumulative totals, so a phase's tokens are
// the delta since the previous reading — never the cumulative figure, which
// would charge the whole run to whichever phase happened to be open last.
func TestMeterAttributesTokenDeltasToTheOpenPhase(t *testing.T) {
	clock := newStepClock(at(0), at(10), at(20))
	meter := NewMeter("anthropic", clock.now)
	meter.Enter(ActivityReasoning)

	meter.Observe(map[string]agent.TokenUsage{
		"model-a": {InputTokens: 100, OutputTokens: 10, CacheReadTokens: 5, CacheWriteTokens: 1, CostUSDTicks: 900},
	})
	meter.Enter(ActivityTool)
	meter.Observe(map[string]agent.TokenUsage{
		"model-a": {InputTokens: 160, OutputTokens: 40, CacheReadTokens: 5, CacheWriteTokens: 1, CostUSDTicks: 1500},
	})
	meter.Close()

	usage := meter.Usage()
	byPhase := map[string]UsageEntry{}
	for _, entry := range usage {
		byPhase[entry.Phase] = entry
	}
	// The first cumulative reading lands on whichever phase is open when the
	// counters first advance — reasoning here, since prepare had no usage.
	reasoning, ok := byPhase[string(ActivityReasoning)]
	if !ok || reasoning.InputTokens != 100 || reasoning.OutputTokens != 10 || reasoning.CostUSDTicks != 900 {
		t.Fatalf("reasoning usage = %+v (ok=%t), want the first cumulative reading", reasoning, ok)
	}
	tool, ok := byPhase[string(ActivityTool)]
	if !ok || tool.InputTokens != 60 || tool.OutputTokens != 30 || tool.CostUSDTicks != 600 {
		t.Fatalf("tool usage = %+v (ok=%t), want only the 60/30/600 delta", tool, ok)
	}
	// A phase with no reported usage must have no row at all, not a zero one.
	if _, present := byPhase[string(ActivityPrepare)]; present {
		t.Fatalf("prepare carries a usage row %+v despite reporting nothing", byPhase[string(ActivityPrepare)])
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
func TestMeterTreatsCounterResetAsFreshUsage(t *testing.T) {
	clock := newStepClock(at(0), at(10))
	meter := NewMeter("anthropic", clock.now)
	meter.Observe(map[string]agent.TokenUsage{"m": {InputTokens: 500, OutputTokens: 200}})
	meter.Observe(map[string]agent.TokenUsage{"m": {InputTokens: 20, OutputTokens: 8}})

	usage := meter.Usage()
	if len(usage) != 1 {
		t.Fatalf("usage = %+v, want one row", usage)
	}
	if usage[0].InputTokens != 520 || usage[0].OutputTokens != 208 {
		t.Fatalf("usage = %+v, want 520/208 (no negative delta)", usage[0])
	}
}

// A model whose counters are all zero has reported nothing; writing it as a
// zero row would make an unreported model indistinguishable from a free one.
func TestMeterSkipsModelsWithNoReportedUsage(t *testing.T) {
	clock := newStepClock(at(0), at(10))
	meter := NewMeter("anthropic", clock.now)
	meter.Observe(map[string]agent.TokenUsage{"silent": {}})

	if usage := meter.Usage(); len(usage) != 0 {
		t.Fatalf("usage = %+v, want no rows for a model that reported nothing", usage)
	}
}

// Usage rows are ordered by phase then model so two runs' payloads diff cleanly.
func TestMeterSortsUsageRows(t *testing.T) {
	clock := newStepClock(at(0), at(10))
	meter := NewMeter("anthropic", clock.now)
	meter.Observe(map[string]agent.TokenUsage{
		"zeta":  {InputTokens: 1},
		"alpha": {InputTokens: 2},
	})

	usage := meter.Usage()
	if len(usage) != 2 || usage[0].Model != "alpha" || usage[1].Model != "zeta" {
		t.Fatalf("usage = %+v, want alpha before zeta", usage)
	}
	if usage[0].Provider != "anthropic" {
		t.Fatalf("provider = %q, want the meter's provider", usage[0].Provider)
	}
}

// A nil meter must be inert: phase marks are diagnostic and must never turn a
// missing meter into a panic on a task path.
func TestMeterNilIsInert(t *testing.T) {
	var meter *Meter
	meter.Enter(ActivityTool)
	meter.Observe(map[string]agent.TokenUsage{"m": {InputTokens: 1}})
	meter.ObserveMessage(agent.Message{Type: agent.MessageToolUse}, 0)
	meter.Close()
	if timings := meter.Timings(); len(timings) != 0 {
		t.Fatalf("timings = %+v, want none from a nil meter", timings)
	}
	if usage := meter.Usage(); len(usage) != 0 {
		t.Fatalf("usage = %+v, want none from a nil meter", usage)
	}
}

// Reading the report after close must not consume the clock again, or the
// terminal report would shift the phase boundaries it just measured.
func TestMeterReportIsIdempotentAfterClose(t *testing.T) {
	clock := newStepClock(at(0), at(120))
	meter := NewMeter("anthropic", clock.now)
	meter.Close()

	first := meter.Timings()
	second := meter.Timings()
	if len(first) != len(second) || first[0].PhaseElapsedMs != second[0].PhaseElapsedMs {
		t.Fatalf("timings changed between reads: %+v then %+v", first, second)
	}
	// Entering after close must not reopen a measured run.
	meter.Enter(ActivityTool)
	if after := meter.Timings(); len(after) != len(first) {
		t.Fatalf("timings after a post-close enter = %+v, want %+v", after, first)
	}
}

func TestMeterTravelsInContext(t *testing.T) {
	meter := NewMeter("anthropic", newStepClock(at(0)).now)
	if got := MeterFromContext(WithMeter(context.Background(), meter)); got != meter {
		t.Fatalf("meter from context = %p, want %p", got, meter)
	}
	if got := MeterFromContext(context.Background()); got != nil {
		t.Fatalf("meter from a bare context = %p, want nil", got)
	}
}

// The message classifier is the whole reason the daemon's drain loop needs a
// single call instead of an inline switch: a tool_use blocks the run on a tool,
// a tool_result with nothing else in flight returns it to the model, and any
// other output while no tool is pending is reasoning.
func TestObserveMessageClassifiesTheActivityItCloses(t *testing.T) {
	cases := []struct {
		name          string
		msg           agent.Message
		inFlightTools int32
		// moves is the phase the classifier opens, or "" when the message
		// leaves the currently open phase alone.
		moves ActivityPhase
	}{
		{"tool_use blocks on the tool", agent.Message{Type: agent.MessageToolUse}, 1, ActivityTool},
		{"tool_result with nothing else in flight reasons again", agent.Message{Type: agent.MessageToolResult}, 1, ActivityReasoning},
		{"tool_result with other tools pending stays put", agent.Message{Type: agent.MessageToolResult}, 2, ""},
		{"text with no tool pending reasons", agent.Message{Type: agent.MessageText}, 0, ActivityReasoning},
		{"text while a tool is pending stays put", agent.Message{Type: agent.MessageText}, 1, ""},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			// enough readings for construction, the pre-enter, and each branch
			clock := newStepClock(at(0), at(10), at(20), at(30))
			meter := NewMeter("anthropic", clock.now)
			meter.Enter(ActivityWaiting)
			meter.ObserveMessage(tt.msg, tt.inFlightTools)
			meter.Close()

			timings := meter.Timings()
			// waiting held the run for 10ms either way; the question is whether
			// the message closed it and opened another phase.
			if entry, ok := timingByPhase(timings, string(ActivityWaiting)); !ok || entry.PhaseElapsedMs != 10 {
				t.Fatalf("waiting = %+v (ok=%t), want the 10ms it actually held", entry, ok)
			}
			// Only prepare and waiting may appear; anything else is a phase the
			// classifier opened.
			for _, entry := range timings {
				if entry.Phase == string(ActivityPrepare) || entry.Phase == string(ActivityWaiting) {
					continue
				}
				if tt.moves == "" {
					t.Fatalf("timings = %+v, want the message to leave the open phase alone", timings)
				}
				if entry.Phase != string(tt.moves) {
					t.Fatalf("timings = %+v, want the message to open %q", timings, tt.moves)
				}
			}
			if tt.moves != "" {
				if _, ok := timingByPhase(timings, string(tt.moves)); !ok {
					t.Fatalf("timings = %+v, want the message to open %q", timings, tt.moves)
				}
			}
		})
	}
}

// The wire shape is what the server stores, so the reported millisecond fields
// must be the recorder's own measurements.
func TestMarkEntriesCarryMeasuredMilliseconds(t *testing.T) {
	entries := MarkEntries([]MarkSample{
		{Phase: "claimed", PhaseElapsed: 20 * time.Millisecond, TotalElapsed: 20 * time.Millisecond},
		{Phase: "prepare_started", PhaseElapsed: 35 * time.Millisecond, TotalElapsed: 55 * time.Millisecond},
	})
	if len(entries) != 2 {
		t.Fatalf("entries = %+v, want 2", entries)
	}
	want := []TimingEntry{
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
func TestMarkEntriesUseStableLifecycleOrder(t *testing.T) {
	entries := MarkEntries([]MarkSample{
		{Phase: "finished", PhaseElapsed: time.Second, TotalElapsed: 9 * time.Second},
		{Phase: "claimed", PhaseElapsed: time.Second, TotalElapsed: time.Second},
	})
	if entries[0].Phase != "claimed" || entries[1].Phase != "finished" {
		t.Fatalf("entries = %+v, want claimed before finished", entries)
	}
}

// A mark this server has never heard of is real measurement from a newer
// daemon: dropping it would silently shrink the reported run time.
func TestMarkEntriesKeepUnknownPhasesAtTheEnd(t *testing.T) {
	entries := MarkEntries([]MarkSample{
		{Phase: "future_mark", PhaseElapsed: time.Second, TotalElapsed: 3 * time.Second},
		{Phase: "claimed", PhaseElapsed: time.Second, TotalElapsed: time.Second},
		{Phase: "another_future_mark", PhaseElapsed: time.Second, TotalElapsed: 4 * time.Second},
	})
	if len(entries) != 3 {
		t.Fatalf("entries = %+v, want all three marks", entries)
	}
	if entries[0].Phase != "claimed" {
		t.Fatalf("entries = %+v, want the known mark first", entries)
	}
	// Unknown phases keep their observed order among themselves.
	if entries[1].Phase != "future_mark" || entries[2].Phase != "another_future_mark" {
		t.Fatalf("unknown marks reordered: %+v", entries)
	}
}

func TestMarkEntriesOfNothingIsNothing(t *testing.T) {
	if entries := MarkEntries(nil); entries != nil {
		t.Fatalf("entries = %+v, want nil for a run that recorded no marks", entries)
	}
}
