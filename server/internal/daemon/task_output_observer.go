package daemon

import (
	"context"
	"sync"
	"time"

	"github.com/multica-ai/multica/server/pkg/agent"
	"github.com/multica-ai/multica/server/pkg/awakeclock"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

// silentResumeRetireThreshold is how long a RESUMED run must have gone without
// a single agent message before a cancellation retires its session.
//
// A healthy resumed turn produces its first thinking/text/tool event within
// seconds; minutes of total silence after a resume means the runtime loaded
// the transcript and then could not drive it — the MUL-8188 shape, where Kiro
// panicked in its agent loop and left session/prompt unanswered. Users cancel
// such runs by hand, and before this the cancelled row kept the session
// resumable, so every later trigger re-entered the same hang.
//
// The threshold keeps an ordinary early cancel ("wrong issue", "let me edit
// the prompt") from discarding a healthy conversation: those land well before
// it. The cost of a false positive is bounded — the next run starts a fresh
// session in the same workdir — while a false negative is an issue that hangs
// on every trigger.
const silentResumeRetireThreshold = 5 * time.Minute

// taskOutputObserver records, for the most recent backend execution of a task,
// when it started and whether it produced any agent output. Unlike
// taskPhaseRecorder (diagnostic-only by contract) it exists to drive the
// silent-resume retirement decision.
//
// Silence is measured on awakeclock, not wall time: a laptop that suspends
// right after a resume and is woken and cancelled later must not have its slept
// time counted as the session failing to answer — on Windows Go's monotonic
// clock keeps counting through sleep, which would permanently retire a healthy
// conversation. Same reasoning as the idle watchdog (MUL-7851 / #9201).
type taskOutputObserver struct {
	// clock returns awake-time readings; nil means awakeclock.Now. Tests
	// inject a fake to simulate host suspend.
	clock func() time.Duration

	mu           sync.Mutex
	started      time.Duration
	begun        bool
	observed     bool
	messageCount int
}

func (o *taskOutputObserver) now() time.Duration {
	if o.clock != nil {
		return o.clock()
	}
	return awakeclock.Now()
}

// begin marks the start of a backend execution. Each execution (including a
// fresh-session retry) resets the observation so the decision always concerns
// the run whose result is being classified.
func (o *taskOutputObserver) begin() {
	if o == nil {
		return
	}
	now := o.now()
	o.mu.Lock()
	o.started = now
	o.begun = true
	o.observed = false
	o.messageCount = 0
	o.mu.Unlock()
}

// markOutput records one message that counts as output (see
// isTaskOutputReceived). The count is per execution, reset by begin, so the
// classifier always sees the run whose result it is judging.
func (o *taskOutputObserver) markOutput() {
	if o == nil {
		return
	}
	o.mu.Lock()
	o.observed = true
	o.messageCount++
	o.mu.Unlock()
}

// messages reports how many output messages the current execution produced.
func (o *taskOutputObserver) messages() int {
	if o == nil {
		return 0
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.messageCount
}

// silentFor reports how much AWAKE time the current execution has run
// without output. ok is false when the execution never started or did
// produce output.
func (o *taskOutputObserver) silentFor() (time.Duration, bool) {
	if o == nil {
		return 0, false
	}
	now := o.now()
	o.mu.Lock()
	defer o.mu.Unlock()
	if !o.begun || o.observed {
		return 0, false
	}
	silent := now - o.started
	if silent < 0 {
		silent = 0
	}
	return silent, true
}

type taskOutputObserverContextKey struct{}

func withTaskOutputObserver(ctx context.Context, o *taskOutputObserver) context.Context {
	return context.WithValue(ctx, taskOutputObserverContextKey{}, o)
}

func taskOutputObserverFromContext(ctx context.Context) *taskOutputObserver {
	o, _ := ctx.Value(taskOutputObserverContextKey{}).(*taskOutputObserver)
	return o
}

// shouldRetireSilentResume reports whether a run's resumed session should be
// retired because the run was cancelled after resuming it and never produced
// any output for at least silentResumeRetireThreshold.
//
// Only cancellation statuses qualify: a failed run already carries an error
// the resume guards classify, and a timeout/idle_watchdog has its own
// failure_reason. priorSessionID == "" means the run started cold, so there
// is no resumed session to blame.
func shouldRetireSilentResume(status, priorSessionID string, silent time.Duration, wasSilent bool) bool {
	if priorSessionID == "" || !wasSilent {
		return false
	}
	switch status {
	case "cancelled", "aborted":
	default:
		return false
	}
	return silent >= silentResumeRetireThreshold
}

// resumeNoOutputFailure reports whether a completed result is the VTX-340
// shape: a resumed session that answered with nothing at all — no task
// message, no tool call, an empty output, and at most one output token.
//
// The only thing that may happen here is a failure, never a replay: a
// saturated session cannot be cured by re-running the same task, and the
// session retired with it makes the next trigger start fresh. A completed run
// that did its work through tool calls has tool messages and output tokens and
// returns false, keeping the empty-output success path intact.
func resumeNoOutputFailure(result agent.Result, priorSessionID string, messages int, tools int32) (string, bool) {
	if result.Status != "completed" {
		return "", false
	}
	if !taskfailure.ResumeNoOutputCompletion(priorSessionID != "", messages, int(tools), result.Output, totalOutputTokens(result.Usage)) {
		return "", false
	}
	return taskfailure.ResumeNoOutputMessage, true
}
