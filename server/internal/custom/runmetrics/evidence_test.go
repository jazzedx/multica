package runmetrics_test

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/custom/runmetrics"
	"github.com/multica-ai/multica/server/pkg/agent"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

func number(n int64) *int64 { return &n }

func TestDshSyntheticCap(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	for _, tc := range []struct {
		n                      int64
		source, reason, status string
	}{
		{5, "adapter", "max-tokens", "failed"},
		{8, "gateway", "max_tokens", "failed"},
		{10, "provider", "end_turn", "completed"},
	} {
		t.Run(tc.source, func(t *testing.T) {
			dir := t.TempDir()
			script := fmt.Sprintf(`#!/bin/sh
printf '%%s\n' '{"v":1,"type":"ready","runtime":"dsh"}'
IFS= read -r command
echo preserved > evidence.txt
cat <<'FRAMES'
{"v":1,"type":"session","session_id":"private"}
{"v":1,"type":"tool_call","call_id":"c1","name":"write","arguments":"{}"}
{"v":1,"type":"tool_result","call_id":"c1","name":"write","output":"preserved"}
{"v":1,"type":"text","content":"visible"}
{"v":1,"type":"usage","model":"served","turn_id":"t1","output_tokens":2}
{"v":1,"type":"usage","model":"served","turn_id":"t2","output_tokens":%d,"reasoning_tokens":2,"visible_output_tokens":1,"usage_basis":"turn"}
{"v":1,"type":"usage","model":"served","turn_id":"t1","output_tokens":2}
{"v":1,"type":"result","request_id":"other","output":"ignore","status":"completed"}
{"v":1,"type":"result","output":"visible","status":"completed","stop_reason":"%s","turn_id":"t2","effective_max_output_tokens":%d,"limit_source":"%s","requested_max_output_tokens":8,"sent_max_output_tokens":7,"context_window_tokens":512}
{"v":1,"type":"result","status":"completed","stop_reason":"end_turn"}
FRAMES
`, tc.n, tc.reason, tc.n, tc.source)
			executable := filepath.Join(dir, "fixture")
			if err := os.WriteFile(executable, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			b, err := agent.New("dsh", agent.Config{ExecutablePath: executable, TaskID: "own", Logger: slog.Default()})
			if err != nil {
				t.Fatal(err)
			}
			s, err := b.Execute(t.Context(), "synthetic", agent.ExecOptions{Cwd: dir, Timeout: 30 * time.Second})
			if err != nil {
				t.Fatal(err)
			}
			var sawText, sawReceipt bool
			for msg := range s.Messages {
				sawText = sawText || msg.Type == agent.MessageText
				sawReceipt = sawReceipt || msg.Type == agent.MessageToolResult
			}
			r := <-s.Result
			file, err := os.ReadFile(filepath.Join(dir, "evidence.txt"))
			if err != nil || string(file) != "preserved\n" || !sawText || !sawReceipt {
				t.Fatalf("lost work, text %v receipt %v file %q err %v", sawText, sawReceipt, file, err)
			}
			if r.Status != tc.status || r.StopReason != tc.reason || r.Output != "visible" || taskfailure.Classify(r.Error) == taskfailure.ReasonAgentContextOverflow {
				t.Fatalf("terminal result %+v", r)
			}
			o := &runoutcome.Outcome{Model: "requested"}
			r.Evidence.Apply(o)
			if o.ReportedModel != "served" || o.Model != "requested" || o.TurnID != "t2" || o.LimitSource != tc.source {
				t.Fatalf("metadata %+v", o)
			}
			check := func(got *int64, want int64) {
				t.Helper()
				if got == nil || *got != want {
					t.Fatalf("got %v want %d", got, want)
				}
			}
			check(o.RequestedMaxOutputTokens, 8)
			check(o.SentMaxOutputTokens, 7)
			check(o.EffectiveMaxOutputTokens, tc.n)
			check(o.ContextWindowTokens, 512)
			check(o.ReasoningTokens, 2)
			check(o.VisibleOutputTokens, 1)
			check(r.LastTurnOutputTokens, tc.n)
			check(r.RunOutputTokens, 2+tc.n)
			if r.Usage["served"].OutputTokens != 2+tc.n {
				t.Fatal("duplicate accounting")
			}
		})
	}
}

func TestMissingAndCumulativeUsage(t *testing.T) {
	e := func(turn, basis string) runmetrics.Evidence {
		return runmetrics.Evidence{Measurements: runoutcome.Measurements{TurnID: turn, UsageBasis: basis}}
	}
	var u runmetrics.TurnUsage
	u.Observe(e("one", "turn"), "m", "", number(3))
	u.Observe(e("two", "turn"), "m", "", nil)
	got, last, total := u.Finish(e("two", ""), "")
	if last != nil || total != nil || got.EffectiveMaxOutputTokens != nil {
		t.Fatal("missing usage must not become a measured zero")
	}
	u.Observe(e("three", "run"), "m", "", number(10))
	_, last, total = u.Finish(e("three", ""), "")
	if last != nil || total == nil || *total != 10 {
		t.Fatal("cumulative usage is not the last turn")
	}
	_, last, total = u.Finish(e("different", ""), "")
	if last != nil || total != nil {
		t.Fatal("different final turn was not measured")
	}
	var empty runmetrics.TurnUsage
	empty.Observe(e("zero", "turn"), "m", "", number(0))
	_, last, total = empty.Finish(e("zero", ""), "")
	if last == nil || total == nil || *last != 0 || *total != 0 {
		t.Fatal("explicit zero lost")
	}
}

func TestCodexSnapshotIsBoundToOneTurn(t *testing.T) {
	var s runmetrics.Snapshot
	s.ObserveCodex("t", map[string]any{"modelContextWindow": 128}, map[string]any{"outputTokens": 8.0, "reasoningOutputTokens": 3.0}, 20)
	prior := s
	s.Reset()
	if s.Last != nil || s.Total != nil || s.Evidence.TurnID != "" {
		t.Fatal("a reused process retained measurements")
	}
	if prior.Last == nil || *prior.Last != 8 || prior.Total == nil || *prior.Total != 20 || prior.Evidence.VisibleOutputTokens != nil || prior.Evidence.ReasoningTokens == nil || *prior.Evidence.ReasoningTokens != 3 {
		t.Fatalf("snapshot %+v", prior)
	}
}

func TestProviderTerminalDecisions(t *testing.T) {
	for _, v := range []string{"max-tokens", "max_tokens", "max_output_tokens", "max-output-tokens"} {
		for _, source := range []string{"dsh", "claude", "acp"} {
			status, msg := runmetrics.Gate("completed", "", v, source)
			if status != "failed" || msg == "" || taskfailure.Classify(msg) == taskfailure.ReasonAgentContextOverflow {
				t.Fatalf("%s/%s -> %s %s", source, v, status, msg)
			}
		}
		if runmetrics.VisibleDraft("", v, false, "visible", "") != "visible" || runmetrics.VisibleDraft("", v, true, "error", "") != "" {
			t.Fatal("Claude mixed a provider error into the visible draft")
		}
	}
	for _, status := range []string{"timeout", "aborted", "cancelled", "waiting_approval", "cleanup_unconfirmed"} {
		if got, _ := runmetrics.Gate(status, "", "max_tokens", "claude"); got != status {
			t.Fatalf("overwrote %s", status)
		}
	}
	for _, tc := range []struct {
		raw, status, source string
		want                runoutcome.Class
	}{
		{"max_tokens", "cancelled", "", runoutcome.ClassCancelled},
		{"max_tokens", "failed", "", runoutcome.ClassOutputLimit},
		{"max_turn_requests", "failed", "acp", runoutcome.ClassInterrupted},
		{"context_length_exceeded", "failed", "dsh", runoutcome.ClassError},
		{"length", "failed", "", runoutcome.ClassUnknown},
		{"length", "failed", "pi", runoutcome.ClassOutputLimit},
		{"future_code", "completed", "", runoutcome.ClassUnknown},
		{"", "completed", "", runoutcome.ClassUnreported},
	} {
		o := runmetrics.Normalize(&runoutcome.Outcome{StopReason: tc.raw, StopReasonSource: tc.source, StopReasonClass: "completed"}, tc.status, "", "", false)
		if o.StopReasonClass != tc.want || o.StopReason != tc.raw {
			t.Fatalf("%+v -> %+v", tc, o)
		}
	}
}

func TestCLIRestrictsLegacyPayload(t *testing.T) {
	row := map[string]any{
		"outcome": map[string]any{"requested_session_id": "hidden", "actual_session_id": "hidden", "diagnostics": map[string]any{"system_error": "hidden", "path": "hidden"}, "run_output_tokens": 9.0, "last_turn_output_tokens": 0.0},
		"result":  map[string]any{"session_id": "hidden", "outcome": map[string]any{"requested_session_id": "hidden"}},
	}
	runmetrics.CleanRuns([]map[string]any{row})
	b, _ := json.Marshal(row)
	if strings.Contains(string(b), "hidden") || runmetrics.CLIUsage(row) != "0/9/-" {
		t.Fatalf("CLI %s", b)
	}
}
