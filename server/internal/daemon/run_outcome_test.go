package daemon

import (
	"testing"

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
		want       runoutcome.ResumeStatus
		wantReason string
	}{
		{
			name:   "no prior session",
			result: agent.Result{Status: "completed", SessionID: "s1"},
			want:   runoutcome.ResumeNotRequested,
		},
		{
			name:   "resumed same session",
			result: agent.Result{Status: "completed", SessionID: "prior"},
			prior:  "prior",
			want:   runoutcome.ResumeResumed,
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
			got := buildRunOutcome(tc.result, tc.prior, tc.freshRetry)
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
	}, "", false)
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
