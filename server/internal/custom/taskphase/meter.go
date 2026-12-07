// Package taskphase is the Go-side customization package for per-phase run
// measurement: it owns the daemon's activity meter and the server's phase
// store, so upstream `server/internal/daemon` and `server/internal/handler`
// keep only thin call sites.
//
// It answers the question the overview board could not answer with run-level
// aggregates — "why did this run take 34 minutes / 11.9M tokens" — by
// partitioning a run's wall time and token consumption across real activity
// phases instead of restating the run total on every phase.
package taskphase

import (
	"context"
	"sort"
	"sync"
	"time"

	"github.com/multica-ai/multica/server/pkg/agent"
)

// ActivityPhase is one contiguous slice of a run's wall time. Unlike the
// one-shot lifecycle marks the daemon already logs, these repeat: a run enters
// `tool` once per tool call, and the report carries the accumulated total.
//
// The set is deliberately closed and small: it splits execution into waiting /
// reasoning / tool time, which is what a run's wall clock actually consists of.
type ActivityPhase string

const (
	// ActivityPrepare covers claim → agent process launch: environment
	// preparation, skill resolution and prompt construction.
	ActivityPrepare ActivityPhase = "prepare"
	// ActivityWaiting is the agent process running with no tool in flight and
	// no output yet — process startup plus the model's time-to-first-token.
	ActivityWaiting ActivityPhase = "waiting"
	// ActivityReasoning is the agent streaming thinking/text while no tool is
	// in flight.
	ActivityReasoning ActivityPhase = "reasoning"
	// ActivityTool is a tool_use observed with its tool_result still pending:
	// the run is blocked on a tool, not on the model.
	ActivityTool ActivityPhase = "tool"
	// ActivityFinalize is turn completion → terminal report: worktree
	// finalization, transcript flush and result reporting.
	ActivityFinalize ActivityPhase = "finalize"
)

// activityOrder is the reporting order. It is the lifecycle order, so two runs
// of the same shape line up row by row without the reader having to sort, and
// it is independent of the order phases were entered in.
var activityOrder = []ActivityPhase{
	ActivityPrepare,
	ActivityWaiting,
	ActivityReasoning,
	ActivityTool,
	ActivityFinalize,
}

// TimingEntry is one phase's measured wall time, in milliseconds.
//
// PhaseElapsedMs is the time attributed to THIS phase; TotalElapsedMs is the
// running total from the start of the run through the end of this phase. Both
// are daemon measurements — nothing here is derived from server timestamps.
type TimingEntry struct {
	Phase          string `json:"phase"`
	PhaseElapsedMs int64  `json:"phase_elapsed_ms"`
	TotalElapsedMs int64  `json:"total_elapsed_ms"`
}

// UsageEntry is one (phase, provider, model) slice of a run's token
// consumption. The counters are deltas attributed to the phase that was open
// when the backend's cumulative counters advanced, so summing every row for a
// run reconstructs that run's own usage total.
type UsageEntry struct {
	Phase            string `json:"phase"`
	Provider         string `json:"provider"`
	Model            string `json:"model"`
	InputTokens      int64  `json:"input_tokens"`
	OutputTokens     int64  `json:"output_tokens"`
	CacheReadTokens  int64  `json:"cache_read_tokens"`
	CacheWriteTokens int64  `json:"cache_write_tokens"`
	// CostUSDTicks is the provider's own price for this phase's usage, in
	// 1e-10 USD. Omitted when the provider reported none.
	CostUSDTicks int64 `json:"cost_usd_ticks,omitempty"`
}

// Meter partitions a run's wall time and token consumption across the activity
// phases above.
//
// It is diagnostic-only: no method has an error path and no caller may use it
// to make a task-state decision. Every method is safe on a nil Meter so a phase
// mark can never panic a task path.
//
// Wall time uses the injected clock; token counters are read from the backend's
// cumulative OnUsage snapshots and differenced here, because a backend reports
// "so far", never "during this phase".
type Meter struct {
	provider string
	now      func() time.Time

	mu       sync.Mutex
	started  time.Time
	entered  time.Time
	current  ActivityPhase
	closed   bool
	elapsed  map[ActivityPhase]time.Duration
	phased   map[ActivityPhase]map[string]agent.TokenUsage
	previous map[string]agent.TokenUsage
}

// NewMeter starts measuring a run. The first clock reading is consumed here, so
// a caller that injects a step clock must account for it.
func NewMeter(provider string, now func() time.Time) *Meter {
	if now == nil {
		now = time.Now
	}
	started := now()
	return &Meter{
		provider: provider,
		now:      now,
		started:  started,
		entered:  started,
		current:  ActivityPrepare,
		elapsed:  make(map[ActivityPhase]time.Duration),
		phased:   make(map[ActivityPhase]map[string]agent.TokenUsage),
		previous: make(map[string]agent.TokenUsage),
	}
}

// Enter closes the currently open phase and opens `phase`. Re-entering a phase
// accumulates into its existing total rather than replacing it.
func (m *Meter) Enter(phase ActivityPhase) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		// A measured run is immutable: the terminal report must describe the
		// boundaries it actually observed, not ones a late caller invented.
		return
	}
	now := m.now()
	m.elapsed[m.current] += now.Sub(m.entered)
	m.entered = now
	m.current = phase
}

// ObserveMessage classifies the wall time a drained backend message closes into
// the real activity it belongs to.
//
// A tool_use means the run is now blocked on a tool; a tool_result with nothing
// else in flight means the model is thinking again; any other output while no
// tool is pending is the model reasoning. inFlightTools is the daemon's own
// count of tool_use messages not yet paired with a tool_result.
func (m *Meter) ObserveMessage(msg agent.Message, inFlightTools int32) {
	if m == nil {
		return
	}
	switch msg.Type {
	case agent.MessageToolUse:
		m.Enter(ActivityTool)
	case agent.MessageToolResult:
		if inFlightTools <= 1 {
			m.Enter(ActivityReasoning)
		}
	default:
		if inFlightTools == 0 {
			m.Enter(ActivityReasoning)
		}
	}
}

// Observe attributes the advance in the backend's cumulative counters since the
// previous reading to the phase that is open right now.
//
// A counter that went DOWN is a backend that restarted its own accounting (a
// fresh-session retry starts a new process at zero), so the new reading is that
// phase's whole usage rather than a negative delta.
func (m *Meter) Observe(usage map[string]agent.TokenUsage) {
	if m == nil || len(usage) == 0 {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	for model, current := range usage {
		delta := current
		if previous, ok := m.previous[model]; ok {
			delta = agent.TokenUsage{
				InputTokens:      nonNegativeDelta(current.InputTokens, previous.InputTokens),
				OutputTokens:     nonNegativeDelta(current.OutputTokens, previous.OutputTokens),
				CacheReadTokens:  nonNegativeDelta(current.CacheReadTokens, previous.CacheReadTokens),
				CacheWriteTokens: nonNegativeDelta(current.CacheWriteTokens, previous.CacheWriteTokens),
				CostUSDTicks:     nonNegativeDelta(current.CostUSDTicks, previous.CostUSDTicks),
			}
		}
		m.previous[model] = current
		if delta.InputTokens == 0 && delta.OutputTokens == 0 && delta.CacheReadTokens == 0 &&
			delta.CacheWriteTokens == 0 && delta.CostUSDTicks <= 0 {
			// Nothing was reported for this model. Writing a zero row would make
			// "never reported" indistinguishable from "genuinely free".
			continue
		}
		byModel := m.phased[m.current]
		if byModel == nil {
			byModel = make(map[string]agent.TokenUsage)
			m.phased[m.current] = byModel
		}
		accumulated := byModel[model]
		accumulated.InputTokens += delta.InputTokens
		accumulated.OutputTokens += delta.OutputTokens
		accumulated.CacheReadTokens += delta.CacheReadTokens
		accumulated.CacheWriteTokens += delta.CacheWriteTokens
		accumulated.CostUSDTicks += delta.CostUSDTicks
		byModel[model] = accumulated
	}
}

// Close seals the run's final phase. Reading the report afterwards is free and
// repeatable; further Enter/Observe calls are ignored.
func (m *Meter) Close() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	m.elapsed[m.current] += m.now().Sub(m.entered)
	m.entered = m.now()
	m.closed = true
}

func nonNegativeDelta(current, previous int64) int64 {
	if current <= previous {
		// A reset, not a regression: the whole new reading belongs to this phase.
		return current
	}
	return current - previous
}

// Timings reports every phase that was actually entered, in lifecycle order.
// A phase that never happened has no row — an absent row means "not measured"
// and the board must render it as unreported rather than zero.
func (m *Meter) Timings() []TimingEntry {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	entries := make([]TimingEntry, 0, len(m.elapsed))
	var total int64
	for _, phase := range activityOrder {
		elapsed, ok := m.elapsed[phase]
		if !ok {
			continue
		}
		ms := elapsed.Milliseconds()
		total += ms
		entries = append(entries, TimingEntry{
			Phase:          string(phase),
			PhaseElapsedMs: ms,
			TotalElapsedMs: total,
		})
	}
	return entries
}

// Usage reports every (phase, model) slice that has real reported usage,
// ordered by phase then model.
func (m *Meter) Usage() []UsageEntry {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	entries := make([]UsageEntry, 0, len(m.phased))
	for _, phase := range activityOrder {
		byModel, ok := m.phased[phase]
		if !ok {
			continue
		}
		models := make([]string, 0, len(byModel))
		for model := range byModel {
			models = append(models, model)
		}
		sort.Strings(models)
		for _, model := range models {
			accumulated := byModel[model]
			entries = append(entries, UsageEntry{
				Phase:            string(phase),
				Provider:         m.provider,
				Model:            model,
				InputTokens:      accumulated.InputTokens,
				OutputTokens:     accumulated.OutputTokens,
				CacheReadTokens:  accumulated.CacheReadTokens,
				CacheWriteTokens: accumulated.CacheWriteTokens,
				CostUSDTicks:     accumulated.CostUSDTicks,
			})
		}
	}
	return entries
}

type meterContextKey struct{}

// WithMeter returns a context carrying the run's meter.
func WithMeter(ctx context.Context, meter *Meter) context.Context {
	return context.WithValue(ctx, meterContextKey{}, meter)
}

// WithNewMeter starts a meter for this run and returns the context carrying it
// alongside the meter itself, so a caller can defer its terminal report.
func WithNewMeter(ctx context.Context, provider string, now func() time.Time) (context.Context, *Meter) {
	meter := NewMeter(provider, now)
	return WithMeter(ctx, meter), meter
}

// MeterFromContext returns the run's meter, or nil when none was installed.
func MeterFromContext(ctx context.Context) *Meter {
	meter, _ := ctx.Value(meterContextKey{}).(*Meter)
	return meter
}

// MarkSample is one lifecycle boundary the daemon already logs. It is the
// package's own copy of the shape so callers convert their recorder's samples
// once instead of this package reaching into an upstream type.
type MarkSample struct {
	Phase        string
	PhaseElapsed time.Duration
	TotalElapsed time.Duration
}

// lifecycleOrder is the order every lifecycle report uses, so two runs of the
// same shape compare row by row without the reader sorting.
var lifecycleOrder = []string{
	"claimed",
	"prepare_started",
	"skills_ready",
	"environment_ready",
	"runtime_started",
	"first_output_received",
	"first_tool_use",
	"turn_completed",
	"finished",
}

// MarkEntries converts retained lifecycle marks into the wire shape, ordered by
// the lifecycle so two runs compare row by row. Unrecognized phases (a newer
// daemon's mark this server has never heard of) are kept at the end in their
// observed order rather than dropped — losing them would silently shrink the
// reported run time.
func MarkEntries(samples []MarkSample) []TimingEntry {
	if len(samples) == 0 {
		return nil
	}
	known := make(map[string]int, len(lifecycleOrder))
	for i, phase := range lifecycleOrder {
		known[phase] = i
	}
	ordered := make([]MarkSample, len(samples))
	copy(ordered, samples)
	sort.SliceStable(ordered, func(i, j int) bool {
		left, leftKnown := known[ordered[i].Phase]
		right, rightKnown := known[ordered[j].Phase]
		if leftKnown && rightKnown {
			return left < right
		}
		// Unknown phases sort after every known one, keeping observed order.
		return leftKnown && !rightKnown
	})
	entries := make([]TimingEntry, 0, len(ordered))
	for _, sample := range ordered {
		entries = append(entries, TimingEntry{
			Phase:          sample.Phase,
			PhaseElapsedMs: sample.PhaseElapsed.Milliseconds(),
			TotalElapsedMs: sample.TotalElapsed.Milliseconds(),
		})
	}
	return entries
}
