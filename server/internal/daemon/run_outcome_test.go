package daemon

import (
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
	"github.com/multica-ai/multica/server/pkg/agent"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

func TestBuildRunOutcome(t *testing.T) {
	last := int64(8192)
	run := int64(24722)
	cases := []struct {
		name       string
		result     agent.Result
		prior      string
		freshRetry bool
		dropReason string
		want       runoutcome.ResumeStatus
		wantReason string
	}{
		{
			name:   "no prior session",
			result: agent.Result{Status: "completed", SessionID: "s1"},
			want:   runoutcome.ResumeNotRequested,
		},
		{
			name:   "same id alone is inconclusive",
			result: agent.Result{Status: "completed", SessionID: "prior"},
			prior:  "prior",
			want:   runoutcome.ResumeUnknown,
		},
		{
			name:       "resume rejected",
			result:     agent.Result{Status: "failed", ResumeRejected: true},
			prior:      "prior",
			want:       runoutcome.ResumeRejected,
			wantReason: "resume_rejected",
		},
		{
			name:       "fresh session fallback",
			result:     agent.Result{Status: "completed", SessionID: "new"},
			prior:      "prior",
			freshRetry: true,
			want:       runoutcome.ResumeNewSession,
			wantReason: "fresh_session_fallback",
		},
		{
			name:       "fresh retry kept first rejected result",
			result:     agent.Result{Status: "failed", ResumeRejected: true},
			prior:      "prior",
			freshRetry: true,
			want:       runoutcome.ResumeRejected,
			wantReason: "resume_rejected",
		},
		{
			name:       "working directory changed drops resume",
			result:     agent.Result{Status: "completed", SessionID: "new"},
			prior:      "prior",
			dropReason: "working_directory_changed",
			want:       runoutcome.ResumeNewSession,
			wantReason: "working_directory_changed",
		},
		{
			name:       "different session without fallback",
			result:     agent.Result{Status: "completed", SessionID: "other"},
			prior:      "prior",
			want:       runoutcome.ResumeNewSession,
			wantReason: "session_changed",
		},
		{
			name:   "no session established",
			result: agent.Result{Status: "failed"},
			prior:  "prior",
			want:   runoutcome.ResumeUnknown,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := buildRunOutcome(tc.result, runOutcomeInput{
				PriorSessionID: tc.prior, FreshRetry: tc.freshRetry, DropReason: tc.dropReason,
			})
			if got.ResumeStatus != tc.want {
				t.Fatalf("resume status = %q, want %q", got.ResumeStatus, tc.want)
			}
			if got.ResumeReason != tc.wantReason {
				t.Fatalf("resume reason = %q, want %q", got.ResumeReason, tc.wantReason)
			}
		})
	}

	got := buildRunOutcome(agent.Result{
		Status: "failed", StopReason: "max_tokens",
		LastTurnOutputTokens: &last, RunOutputTokens: &run,
	}, runOutcomeInput{})
	if got.StopReason != "max_tokens" {
		t.Fatalf("stop reason = %q", got.StopReason)
	}
	if got.LastTurnOutputTokens == nil || *got.LastTurnOutputTokens != 8192 {
		t.Fatalf("last turn output tokens = %v", got.LastTurnOutputTokens)
	}
	if got.RunOutputTokens == nil || *got.RunOutputTokens != 24722 {
		t.Fatalf("run output tokens = %v", got.RunOutputTokens)
	}
	if got.EffectiveMaxOutputTokens != nil {
		t.Fatalf("unreported cap must stay nil, got %v", *got.EffectiveMaxOutputTokens)
	}
}

func TestBuildRunOutcomeResumeEvidence(t *testing.T) {
	dir := t.TempDir()
	got := buildRunOutcome(agent.Result{
		Status: "completed", SessionID: "prior", ResumeConfirmed: true,
	}, runOutcomeInput{
		PriorSessionID: "prior", PriorWorkDir: dir, WorkDir: dir,
		RuntimeID: "rt-1", Model: "dsh/model",
	})
	if got.ResumeRequested == nil || !*got.ResumeRequested {
		t.Fatalf("resume_requested = %v, want true", got.ResumeRequested)
	}
	if got.Resumed == nil || !*got.Resumed {
		t.Fatalf("resumed = %v, want true", got.Resumed)
	}
	if got.RequestedSessionID != "" || got.ActualSessionID != "" {
		t.Fatalf("session ids = %q/%q", got.RequestedSessionID, got.ActualSessionID)
	}
	if got.WorkDirMatches == nil || !*got.WorkDirMatches {
		t.Fatalf("work_dir_matches = %v, want true", got.WorkDirMatches)
	}
	if got.RuntimeID != "rt-1" || got.Model != "dsh/model" {
		t.Fatalf("runtime/model = %q/%q", got.RuntimeID, got.Model)
	}

	other := t.TempDir()
	dropped := buildRunOutcome(agent.Result{Status: "completed", SessionID: "fresh"}, runOutcomeInput{
		PriorSessionID: "prior", PriorWorkDir: dir, WorkDir: other,
		DropReason: "working_directory_changed",
	})
	if dropped.WorkDirMatches == nil || *dropped.WorkDirMatches {
		t.Fatalf("work_dir_matches = %v, want false", dropped.WorkDirMatches)
	}
	if dropped.ResumeReason != "working_directory_changed" || dropped.Resumed == nil || *dropped.Resumed {
		t.Fatalf("unexpected drop outcome: %#v", dropped)
	}
}

func TestStartupOutcomeFromError(t *testing.T) {
	inner := withStartupDiagnostics(osError("permission denied"), "preflight", "resolve_executable", filepath.Join(homeDirOrEmpty(), "bin", "tool"), "exited")
	got := startupOutcomeFromError(inner)
	if got == nil || got.Diagnostics == nil {
		t.Fatal("expected diagnostics")
	}
	if got.Diagnostics.Step != "preflight" || got.Diagnostics.Operation != "resolve_executable" {
		t.Fatalf("diagnostics = %#v", got.Diagnostics)
	}
	if got.Diagnostics.At == "" || got.Diagnostics.SystemError == "" {
		t.Fatalf("diagnostics missing time/error: %#v", got.Diagnostics)
	}
	if strings.Contains(got.Diagnostics.Path, homeDirOrEmpty()+string(os.PathSeparator)) && homeDirOrEmpty() != "" {
		t.Fatalf("path not sanitized: %q", got.Diagnostics.Path)
	}
	if startupOutcomeFromError(errors.New("ordinary failure")) != nil {
		t.Fatal("ordinary errors must not get startup diagnostics")
	}
}

type osError string

func (e osError) Error() string { return string(e) }

func homeDirOrEmpty() string {
	h, _ := os.UserHomeDir()
	return h
}

func TestGuardedResumeRequiresTheOriginalDirectory(t *testing.T) {
	oldDir, newDir := t.TempDir(), t.TempDir()
	for _, provider := range []string{"codex", "hermes", "claude"} {
		for _, dir := range []string{oldDir, newDir} {
			task := Task{RequireResumeDirectory: true, PriorSessionID: "opaque", PriorWorkDir: oldDir}
			ctx := execenv.TaskContextForEnv{PriorSessionResumed: true}
			allowed := gateResumeToReachableSession(&task, &ctx, provider, dir, true, false, true, true, slog.Default())
			if want := dir == oldDir; allowed != want || ctx.PriorSessionResumed != want || (task.PriorSessionID != "") != want {
				t.Fatalf("directory guard for %s allowed=%v want=%v", provider, allowed, want)
			}
		}
	}
}
