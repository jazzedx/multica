package daemon

import (
	"context"
	"sort"
	"sync"
	"time"

	"github.com/multica-ai/multica/server/pkg/agent"
)

// taskActivityPhase is one contiguous slice of a run's wall time. Unlike the
// one-shot lifecycle marks in taskPhaseRecorder, these repeat: a run enters
// `tool` once per tool call, and the report carries the accumulated total.
//
// The set is deliberately closed and small. It answers the question the board
// was unable to answer with run-level aggregates — "why did this run take 34
// minutes" — by splitting execution into waiting / reasoning / tool time, which
// are the three things a run's wall clock actually consists of.
type taskActivityPhase string

const (
	// taskActivityPrepare covers claim → agent process launch: environment
	// preparation, skill resolution and prompt construction.
	taskActivityPrepare taskActivityPhase = "prepare"
	// taskActivityWaiting is the agent process running with no tool in flight
	// and no output yet — process startup plus the model's time-to-first-token.
	taskActivityWaiting taskActivityPhase = "waiting"
	// taskActivityReasoning is the agent streaming thinking/text while no tool
	// is in flight.
	taskActivityReasoning taskActivityPhase = "reasoning"
	// taskActivityTool is a tool_use observed with its tool_result still
	// pending: the run is blocked on a tool, not on the model.
	taskActivityTool taskActivityPhase = "tool"
	// taskActivityFinalize is turn completion → terminal report: worktree
	// finalization, transcript flush and result reporting.
	taskActivityFinalize taskActivityPhase = "finalize"
)

// taskActivityPhaseOrder is the reporting order. It is the lifecycle order, so
// two runs of the same shape line up row by row without the reader having to
// sort, and it is independent of the order phases were entered in.
var taskActivityPhaseOrder = []taskActivityPhase{
	taskActivityPrepare,
	taskActivityWaiting,
	taskActivityReasoning,
	taskActivityTool,
	taskActivityFinalize,
}

// TaskPhaseTimingEntry is one phase's measured wall time, in milliseconds.
//
// PhaseElapsedMs is the time attributed to THIS phase; TotalElapsedMs is the
// running total from the start of the run through the end of this phase. Both
// are daemon measurements — nothing here is derived from server timestamps.
type TaskPhaseTimingEntry struct {
	Phase          string `json:"phase"`
	PhaseElapsedMs int64  `json:"phase_elapsed_ms"`
	TotalElapsedMs int64  `json:"total_elapsed_ms"`
}

// TaskPhaseUsageEntry is one (phase, provider, model) slice of a run's token
// consumption. The counters are deltas attributed to the phase that was open
// when the backend's cumulative counters advanced, so summing every row for a
// run reconstructs that run's own usage total.
type TaskPhaseUsageEntry struct {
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

// taskPhaseMeter partitions a run's wall time and token consumption across the
// activity phases above.
//
// It is diagnostic-only, like taskPhaseRecorder: no method has an error path and
// no caller may use it to make a task-state decision. Every method is safe on a
// nil meter so a phase mark can never panic a task path.
//
// Wall time uses the injected clock; token counters are read from the backend's
// cumulative OnUsage snapshots and differenced here, because a backend reports
// "so far", never "during this phase".
type taskPhaseMeter struct {
	provider string
	now      func() time.Time

	mu       sync.Mutex
	started  time.Time
	entered  time.Time
	current  taskActivityPhase
	closed   bool
	elapsed  map[taskActivityPhase]time.Duration
	phased   map[taskActivityPhase]map[string]agent.TokenUsage
	previous map[string]agent.TokenUsage
}

func newTaskPhaseMeter(provider string, now func() time.Time) *taskPhaseMeter {
	if now == nil {
		now = time.Now
	}
	started := now()
	return &taskPhaseMeter{
		provider: provider,
		now:      now,
		started:  started,
		entered:  started,
		current:  taskActivityPrepare,
		elapsed:  make(map[taskActivityPhase]time.Duration),
		phased:   make(map[taskActivityPhase]map[string]agent.TokenUsage),
		previous: make(map[string]agent.TokenUsage),
	}
}

// enter closes the currently open phase and opens `phase`. Re-entering a phase
// accumulates into its existing total rather than replacing it.
func (m *taskPhaseMeter) enter(phase taskActivityPhase) {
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

// observe attributes the advance in the backend's cumulative counters since the
// previous reading to the phase that is open right now.
//
// A counter that went DOWN is a backend that restarted its own accounting (a
// fresh-session retry starts a new process at zero), so the new reading is that
// phase's whole usage rather than a negative delta.
func (m *taskPhaseMeter) observe(usage map[string]agent.TokenUsage) {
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

// close seals the run's final phase. Reading the report afterwards is free and
// repeatable; further enter/observe calls are ignored.
func (m *taskPhaseMeter) close() {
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

// timings reports every phase that was actually entered, in lifecycle order.
// A phase that never happened has no row — an absent row means "not measured"
// and the board must render it as unreported rather than zero.
func (m *taskPhaseMeter) timings() []TaskPhaseTimingEntry {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	entries := make([]TaskPhaseTimingEntry, 0, len(m.elapsed))
	var total int64
	for _, phase := range taskActivityPhaseOrder {
		elapsed, ok := m.elapsed[phase]
		if !ok {
			continue
		}
		ms := elapsed.Milliseconds()
		total += ms
		entries = append(entries, TaskPhaseTimingEntry{
			Phase:          string(phase),
			PhaseElapsedMs: ms,
			TotalElapsedMs: total,
		})
	}
	return entries
}

// usage reports every (phase, model) slice that has real reported usage,
// ordered by phase then model.
func (m *taskPhaseMeter) usage() []TaskPhaseUsageEntry {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	entries := make([]TaskPhaseUsageEntry, 0, len(m.phased))
	for _, phase := range taskActivityPhaseOrder {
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
			entries = append(entries, TaskPhaseUsageEntry{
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

type taskPhaseMeterContextKey struct{}

func withTaskPhaseMeter(ctx context.Context, meter *taskPhaseMeter) context.Context {
	return context.WithValue(ctx, taskPhaseMeterContextKey{}, meter)
}

func taskPhaseMeterFromContext(ctx context.Context) *taskPhaseMeter {
	meter, _ := ctx.Value(taskPhaseMeterContextKey{}).(*taskPhaseMeter)
	return meter
}

// taskPhaseTimingEntries converts retained lifecycle marks into the wire shape,
// ordered by the lifecycle so two runs compare row by row. Unrecognized phases
// (a newer daemon's mark this server has never heard of) are kept at the end in
// their observed order rather than dropped — losing them would silently shrink
// the reported run time.
func taskPhaseTimingEntries(samples []taskPhaseSample) []TaskPhaseTimingEntry {
	if len(samples) == 0 {
		return nil
	}
	known := make(map[taskPhase]int, len(taskPhaseOrder))
	for i, phase := range taskPhaseOrder {
		known[phase] = i
	}
	ordered := make([]taskPhaseSample, len(samples))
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
	entries := make([]TaskPhaseTimingEntry, 0, len(ordered))
	for _, sample := range ordered {
		entries = append(entries, TaskPhaseTimingEntry{
			Phase:          string(sample.Phase),
			PhaseElapsedMs: sample.PhaseElapsed.Milliseconds(),
			TotalElapsedMs: sample.TotalElapsed.Milliseconds(),
		})
	}
	return entries
}
