package execenv

import (
	"strings"
	"testing"
)

// TestWorkbenchAssistantTaskKind pins that a workbench assistant one-shot
// task gets its own brief (no issue workflow, no comment delivery), so the
// coding agent answers the server-assembled JSON prompt directly instead of
// hunting for a nonexistent issue or looping over tools.
func TestWorkbenchAssistantTaskKind(t *testing.T) {
	t.Parallel()
	ctx := TaskContextForEnv{
		WorkbenchAssistantPrompt: "只输出 JSON",
		AgentName:                "Mika",
		AgentID:                  "agent-1",
		AgentSkills:              []SkillContextForEnv{{Name: "skill-x", Description: "x"}},
	}

	if got := classifyTask(ctx); got != kindWorkbench {
		t.Fatalf("classifyTask = %d, want kindWorkbench", got)
	}
	if kindWorkbench.hasIssueContext() {
		t.Fatal("workbench assistant must not be treated as an issue task")
	}

	out := buildMetaSkillContent("claude", ctx)
	for _, want := range []string{
		"## Available Commands",
		"one-shot workbench assistant turn",
		"captured directly as the workbench reply",
		"## Output",
		"## Skills",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("workbench brief missing %q\n---\n%s", want, out)
		}
	}
	for _, unwanted := range []string{
		"Every issue turn runs the same workflow",
		"Post your final results as a comment",
		"Final results MUST be delivered via `multica issue comment add`",
		"## Issue Body Formatting",
		"## Comment Formatting",
		"## Repositories",
		"## Sub-issue Creation",
		"## Attachments",
	} {
		if strings.Contains(out, unwanted) {
			t.Errorf("workbench brief must not contain issue-only guidance %q\n---\n%s", unwanted, out)
		}
	}
}
