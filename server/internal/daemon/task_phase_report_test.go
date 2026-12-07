package daemon

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/pkg/agent"
)

type phaseReport struct {
	Marks   []TaskPhaseTimingEntry `json:"marks"`
	Timings []TaskPhaseTimingEntry `json:"timings"`
	Usage   []TaskPhaseUsageEntry  `json:"usage"`
}

type phaseTransport func(*http.Request) (*http.Response, error)

func (f phaseTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// The daemon must post its measured phases to the phases endpoint, not to the
// usage endpoint — a phase report is a different grain from a run-level usage
// report, and conflating them would overwrite the run total.
func TestClientReportTaskPhasesPostsMeasuredBreakdown(t *testing.T) {
	var got phaseReport
	var path string
	client := NewClient("http://phases.invalid")
	client.client.Transport = phaseTransport(func(r *http.Request) (*http.Response, error) {
		path = r.URL.Path
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Errorf("decode phases: %v", err)
			return nil, err
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{}`)), Header: make(http.Header)}, nil
	})

	err := client.ReportTaskPhases(context.Background(), "task-1",
		[]TaskPhaseTimingEntry{{Phase: "claimed", PhaseElapsedMs: 20, TotalElapsedMs: 20}},
		[]TaskPhaseTimingEntry{{Phase: "prepare", PhaseElapsedMs: 20, TotalElapsedMs: 20}},
		[]TaskPhaseUsageEntry{{Phase: "prepare", Provider: "anthropic", Model: "m", InputTokens: 5}},
	)
	if err != nil {
		t.Fatalf("ReportTaskPhases() error = %v", err)
	}
	if path != "/api/daemon/tasks/task-1/phases" {
		t.Fatalf("path = %q, want the phases endpoint", path)
	}
	if len(got.Marks) != 1 || got.Marks[0].Phase != "claimed" {
		t.Fatalf("marks = %+v, want the recorded lifecycle mark", got.Marks)
	}
	if len(got.Timings) != 1 || got.Timings[0].Phase != "prepare" {
		t.Fatalf("timings = %+v, want the measured activity phase", got.Timings)
	}
	if len(got.Usage) != 1 || got.Usage[0].InputTokens != 5 {
		t.Fatalf("usage = %+v, want the per-phase token delta", got.Usage)
	}
}

// A run that measured nothing must not send a request at all. An empty report
// would be indistinguishable from a collected-but-empty one, and the server
// reads "no rows" as "this run predates phase collection".
func TestClientReportTaskPhasesSkipsEmptyReport(t *testing.T) {
	requests := 0
	client := NewClient("http://phases.invalid")
	client.client.Transport = phaseTransport(func(r *http.Request) (*http.Response, error) {
		requests++
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{}`)), Header: make(http.Header)}, nil
	})

	if err := client.ReportTaskPhases(context.Background(), "task-1", nil, nil, nil); err != nil {
		t.Fatalf("ReportTaskPhases() error = %v", err)
	}
	if requests != 0 {
		t.Fatalf("requests = %d, want 0 for a run that measured nothing", requests)
	}
}

// handleTask must report the phases it measured on the ordinary completion path,
// including the boundary marks it already logs.
func TestHandleTaskReportsMeasuredPhases(t *testing.T) {
	var mu sync.Mutex
	var reports []phaseReport
	d := newPhaseReportDaemon(t, &mu, &reports)
	d.runtimeIndex = map[string]Runtime{"runtime-1": {ID: "runtime-1", Provider: "anthropic"}}
	d.cancelPollInterval = time.Hour
	d.runner = taskRunnerFunc(func(context.Context, Task, string, int, *slog.Logger) (TaskResult, error) {
		return TaskResult{Status: "completed"}, nil
	})

	d.handleTask(context.Background(), Task{ID: "task-1", RuntimeID: "runtime-1"}, newTestTaskSlot(0))

	mu.Lock()
	defer mu.Unlock()
	if len(reports) != 1 {
		t.Fatalf("phase reports = %d, want 1", len(reports))
	}
	report := reports[0]
	if len(report.Marks) == 0 {
		t.Fatalf("report carries no lifecycle marks: %+v", report)
	}
	if report.Marks[0].Phase != string(taskPhaseClaimed) {
		t.Fatalf("first mark = %q, want claimed", report.Marks[0].Phase)
	}
	if report.Marks[len(report.Marks)-1].Phase != string(taskPhaseFinished) {
		t.Fatalf("last mark = %q, want finished", report.Marks[len(report.Marks)-1].Phase)
	}
	// The runner never launched an agent, so the only measured activity is
	// prepare — and it must be reported rather than dropped.
	if len(report.Timings) != 1 || report.Timings[0].Phase != string(taskActivityPrepare) {
		t.Fatalf("timings = %+v, want a single prepare row", report.Timings)
	}
}

// A run whose runner fails must still report what it measured. Losing the
// breakdown on the failure path would hide exactly the runs the board exists to
// explain.
func TestHandleTaskReportsPhasesOnRunnerFailure(t *testing.T) {
	var mu sync.Mutex
	var reports []phaseReport
	d := newPhaseReportDaemon(t, &mu, &reports)
	d.runtimeIndex = map[string]Runtime{"runtime-1": {ID: "runtime-1", Provider: "anthropic"}}
	d.cancelPollInterval = time.Hour
	d.runner = taskRunnerFunc(func(context.Context, Task, string, int, *slog.Logger) (TaskResult, error) {
		return TaskResult{Status: "failed"}, nil
	})

	d.handleTask(context.Background(), Task{ID: "task-1", RuntimeID: "runtime-1"}, newTestTaskSlot(0))

	mu.Lock()
	defer mu.Unlock()
	if len(reports) != 1 {
		t.Fatalf("phase reports = %d, want 1 even when the run failed", len(reports))
	}
	if len(reports[0].Timings) == 0 {
		t.Fatalf("failed run reported no activity phases: %+v", reports[0])
	}
}

// The meter must observe the same cumulative counters the live usage flush
// reads, so a run's per-phase tokens and its run-level total come from one
// source and cannot disagree.
func TestRunTaskPhaseMeterSeesLiveUsageCounters(t *testing.T) {
	meter := newTaskPhaseMeter("anthropic", time.Now)
	ctx := withTaskPhaseMeter(context.Background(), meter)

	// The live flush path stores entries; the meter must see the raw counters.
	opts := agent.ExecOptions{OnUsage: func(usage map[string]agent.TokenUsage) {
		meter.observe(usage)
	}}
	opts.OnUsage(map[string]agent.TokenUsage{"m": {InputTokens: 40, OutputTokens: 12}})
	meter.close()

	if got := taskPhaseMeterFromContext(ctx); got != meter {
		t.Fatalf("meter did not travel in context")
	}
	usage := meter.usage()
	if len(usage) != 1 || usage[0].InputTokens != 40 || usage[0].OutputTokens != 12 {
		t.Fatalf("usage = %+v, want the observed counters", usage)
	}
}

// newPhaseReportDaemon returns a daemon whose client records every phase report
// it posts and lets every other daemon callback succeed, so a run reaches its
// terminal report and the phase report is observable.
func newPhaseReportDaemon(t *testing.T, mu *sync.Mutex, reports *[]phaseReport) *Daemon {
	t.Helper()
	client := NewClient("http://phases.invalid")
	client.client.Transport = phaseTransport(func(r *http.Request) (*http.Response, error) {
		if !strings.HasSuffix(r.URL.Path, "/phases") {
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{}`)), Header: make(http.Header)}, nil
		}
		var report phaseReport
		if err := json.NewDecoder(r.Body).Decode(&report); err != nil {
			t.Errorf("decode phase report: %v", err)
			return nil, err
		}
		mu.Lock()
		*reports = append(*reports, report)
		mu.Unlock()
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{}`)), Header: make(http.Header)}, nil
	})
	return &Daemon{client: client, logger: slog.Default()}
}