package daemon

import (
	"crypto/sha256"
	"encoding/hex"
	"testing"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
)

func realRuntimeBrief(t *testing.T) string {
	t.Helper()
	taskCtx := execenv.TaskContextForEnv{
		IssueID:            "issue-1",
		AgentName:          "Eve",
		AgentID:            "eve-1",
		AgentInstructions:  "be precise",
		ProjectDescription: "project ctx",
		AgentSkills: []execenv.SkillContextForEnv{{
			Name:        "PR Review",
			Description: "Use when reviewing a pull request.",
			Content:     "---\nname: pr-review\n---\n\nbody",
		}},
	}
	brief, err := execenv.InjectRuntimeConfig(t.TempDir(), "claude", taskCtx)
	if err != nil {
		t.Fatalf("InjectRuntimeConfig: %v", err)
	}
	if brief == "" {
		t.Fatal("runtime brief is empty")
	}
	return brief
}

func TestRunfastReceiptStablePrefix(t *testing.T) {
	brief := realRuntimeBrief(t)
	workDir := t.TempDir()
	base := contextReceiptInput{
		Provider:       "claude",
		RuntimeVersion: "2.1.220",
		WorkDir:        workDir,
		Prompt:         "first prompt for issue one",
		RuntimeBrief:   brief,
		BriefWritten:   true,
	}
	first := buildContextReceipt(base)

	volatile := base
	volatile.Prompt = "second prompt with new comment and different wording"
	volatile.ResumedSession = true
	volatile.FreshRetry = true
	volatile.EnvReused = true
	volatile.WorkDir = t.TempDir()
	second := buildContextReceipt(volatile)

	sum := sha256.Sum256([]byte("runfast.stable_prefix.v1\x00" + brief))
	wantDigest := hex.EncodeToString(sum[:])[:12]
	if first.StablePrefixSHA256 != wantDigest || second.StablePrefixSHA256 != wantDigest {
		t.Fatalf("digests = %q / %q, want independent %q", first.StablePrefixSHA256, second.StablePrefixSHA256, wantDigest)
	}
	if first.StablePrefixBytes != len(brief) || second.StablePrefixBytes != len(brief) {
		t.Fatalf("stable_prefix_bytes = %d / %d, want %d", first.StablePrefixBytes, second.StablePrefixBytes, len(brief))
	}
	if first.StablePrefixBytes != first.BriefBytes {
		t.Fatalf("stable_prefix_bytes %d != brief_bytes %d", first.StablePrefixBytes, first.BriefBytes)
	}
	if first.SchemaVersion != ContextReceiptSchemaVersion {
		t.Fatalf("schema version = %d, want %d", first.SchemaVersion, ContextReceiptSchemaVersion)
	}

	// Mutating any byte of the brief changes the digest.
	mutated := brief[:len(brief)-1] + "X"
	if mutated == brief {
		mutated = brief[:len(brief)-1] + "Y"
	}
	mutatedReceipt := buildContextReceipt(contextReceiptInput{
		Provider: "claude", WorkDir: workDir, RuntimeBrief: mutated, BriefWritten: true,
	})
	if mutatedReceipt.StablePrefixSHA256 == first.StablePrefixSHA256 {
		t.Fatal("digest unchanged after mutating the brief")
	}

	// Existing source metadata keeps its own meaning and value.
	briefSource := receiptSource(t, first, ReceiptKindRuntimeBrief, "")
	if briefSource.SHA256 != receiptHash(brief) || briefSource.Bytes != len(brief) {
		t.Fatalf("runtime_brief source = %+v", briefSource)
	}
	volatileBriefSource := receiptSource(t, second, ReceiptKindRuntimeBrief, "")
	if volatileBriefSource.SHA256 != briefSource.SHA256 {
		t.Fatalf("brief source hash changed with volatile input: %q vs %q", volatileBriefSource.SHA256, briefSource.SHA256)
	}
	promptSource := receiptSource(t, first, ReceiptKindTaskPrompt, "")
	volatilePromptSource := receiptSource(t, second, ReceiptKindTaskPrompt, "")
	if promptSource.SHA256 != receiptHash(base.Prompt) || volatilePromptSource.SHA256 != receiptHash(volatile.Prompt) {
		t.Fatalf("prompt source hashes = %q / %q", promptSource.SHA256, volatilePromptSource.SHA256)
	}
}

func TestRunfastReceiptWarmReuse(t *testing.T) {
	tests := []struct {
		name       string
		envReused  bool
		resumed    bool
		freshRetry bool
		want       string
	}{
		{name: "cold", want: "cold"},
		{name: "session", resumed: true, want: "reused_session"},
		{name: "workdir", envReused: true, want: "reused_workdir"},
		{name: "session and workdir", envReused: true, resumed: true, want: "reused_session_workdir"},
		{name: "fallback fresh", envReused: true, resumed: true, freshRetry: true, want: "fallback_fresh"},
	}
	brief := realRuntimeBrief(t)
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := buildContextReceipt(contextReceiptInput{
				Provider:       "claude",
				WorkDir:        t.TempDir(),
				RuntimeBrief:   brief,
				BriefWritten:   true,
				Prompt:         "prompt",
				EnvReused:      tt.envReused,
				ResumedSession: tt.resumed,
				FreshRetry:     tt.freshRetry,
			})
			if r.WarmReuse != tt.want {
				t.Fatalf("warm_reuse = %q, want %q", r.WarmReuse, tt.want)
			}
			if r.ResumedSession != tt.resumed || r.FreshRetry != tt.freshRetry {
				t.Fatalf("existing flags changed: resumed=%v fresh=%v", r.ResumedSession, r.FreshRetry)
			}
			if r.BriefBytes != len(brief) || r.StablePrefixBytes != len(brief) {
				t.Fatalf("brief sizes = %d / %d, want %d", r.BriefBytes, r.StablePrefixBytes, len(brief))
			}
		})
	}
}
