package daemon

import (
	"context"
	"log/slog"
	"time"

	"github.com/multica-ai/multica/server/internal/custom/taskphase"
	"github.com/multica-ai/multica/server/pkg/agent"
)

// The activity meter lives in the custom package; these are the thin adapters
// the daemon's task paths call. See server/internal/custom/taskphase for the
// measurement rules.

// reportTaskPhases seals this run's measurements and posts them. It runs on
// every exit path of handleTask, including early returns after the claim: a run
// that died before the agent started still spent real time in prepare, and
// dropping it would make the board's breakdown disagree with the run's own
// duration.
func (d *Daemon) reportTaskPhases(ctx context.Context, taskID string, recorder *taskPhaseRecorder, meter *taskphase.Meter, taskLog *slog.Logger) {
	recorder.Mark(taskPhaseFinished)
	meter.Close()
	reportCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), terminalTaskReportTimeout)
	defer cancel()
	if err := d.client.ReportTaskPhases(reportCtx, taskID,
		taskPhaseTimingEntries(recorder.Samples()), meter.Timings(), meter.Usage()); err != nil {
		taskLog.Warn("report task phases failed", "error", err)
	}
}

func newTaskPhaseMeter(provider string, now func() time.Time) *taskphase.Meter {
	return taskphase.NewMeter(provider, now)
}

func withTaskPhaseMeter(ctx context.Context, meter *taskphase.Meter) context.Context {
	return taskphase.WithMeter(ctx, meter)
}

func taskPhaseMeterFromContext(ctx context.Context) *taskphase.Meter {
	return taskphase.MeterFromContext(ctx)
}

// taskPhaseTimingEntries converts the recorder's retained lifecycle marks into
// the wire shape. The recorder's sample type is daemon-local, so the conversion
// to the custom package's shape happens here and nowhere else.
func taskPhaseTimingEntries(samples []taskPhaseSample) []taskphase.TimingEntry {
	if len(samples) == 0 {
		return nil
	}
	marks := make([]taskphase.MarkSample, 0, len(samples))
	for _, sample := range samples {
		marks = append(marks, taskphase.MarkSample{
			Phase:        string(sample.Phase),
			PhaseElapsed: sample.PhaseElapsed,
			TotalElapsed: sample.TotalElapsed,
		})
	}
	return taskphase.MarkEntries(marks)
}

// TaskPhaseTimingEntry and TaskPhaseUsageEntry are the wire shapes the client
// posts. They are aliases so the daemon's report path reads the same as before
// the meter moved into the custom package.
type TaskPhaseTimingEntry = taskphase.TimingEntry

type TaskPhaseUsageEntry = taskphase.UsageEntry

// taskActivityPhase names the activity phases the meter partitions a run into.
type taskActivityPhase = taskphase.ActivityPhase

const (
	taskActivityPrepare   = taskphase.ActivityPrepare
	taskActivityWaiting   = taskphase.ActivityWaiting
	taskActivityReasoning = taskphase.ActivityReasoning
	taskActivityTool      = taskphase.ActivityTool
	taskActivityFinalize  = taskphase.ActivityFinalize
)

// observeTaskPhaseMessage is the single call the drain loop makes per message.
func observeTaskPhaseMessage(meter *taskphase.Meter, msg agent.Message, inFlightTools int32) {
	meter.ObserveMessage(msg, inFlightTools)
}
