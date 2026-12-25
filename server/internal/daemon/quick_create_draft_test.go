package daemon

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestQuickCreateDraftStaging(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	text := "Investigate timeout in worker queue.\nKeep logs intact."
	name := stageQuickCreateRequest(dir, Task{QuickCreatePrompt: text})
	if name == "" {
		t.Fatal("expected staged draft filename")
	}
	got, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil || string(got) != text {
		t.Fatalf("staged draft = %q (%v), want %q", got, err, text)
	}
	prompt := BuildPrompt(Task{QuickCreatePrompt: text}, "codex", func(o *promptOpts) { o.requestDraft = name })
	if !strings.Contains(prompt, "--description-file ./"+name) {
		t.Fatalf("quick-create prompt missing staged draft hint:\n%s", prompt)
	}

	for label, task := range map[string]Task{
		"mention":   {QuickCreatePrompt: "Check why [@Deploy-Boy](mention://agent/1) failed"},
		"sub-issue": {QuickCreatePrompt: text, ParentIssueID: "parent-1"},
	} {
		staged := stageQuickCreateRequest(dir, task)
		if staged == "" {
			t.Errorf("%s: expected staged draft filename, got empty", label)
		}
	}

	for label, task := range map[string]Task{
		"empty":          {QuickCreatePrompt: ""},
		"whitespace":     {QuickCreatePrompt: "   \n\t  "},
		"source-context": {QuickCreatePrompt: text, QuickCreateSourceContext: json.RawMessage(`{"x":1}`)},
	} {
		if got := stageQuickCreateRequest(dir, task); got != "" {
			t.Errorf("%s: staged %q, want empty", label, got)
		}
	}
}
