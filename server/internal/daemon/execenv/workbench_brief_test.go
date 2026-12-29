package execenv

import (
	"encoding/json"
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
		"## Skills",
		"skill-x",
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

// TestWorkbenchAssistantBriefMentionsAttachedProjectResources pins that a
// research workbench task carrying project resources lets the agent read them
// read-only as evidence, while keeping the one-shot text-only delivery rules.
func TestWorkbenchAssistantBriefMentionsAttachedProjectResources(t *testing.T) {
	t.Parallel()
	ctx := TaskContextForEnv{
		WorkbenchAssistantPrompt: "只输出 JSON",
		AgentName:                "Mika",
		AgentID:                  "agent-1",
		ProjectResources: []ProjectResourceForEnv{{
			ID:           "r-1",
			ResourceType: "github_repo",
			ResourceRef:  json.RawMessage(`{"url":"https://github.com/acme/app.git","ref":"main"}`),
		}},
	}

	if got := classifyTask(ctx); got != kindWorkbench {
		t.Fatalf("classifyTask = %d, want kindWorkbench", got)
	}
	out := buildMetaSkillContent("claude", ctx)
	for _, want := range []string{
		"Project resources are attached read-only",
		"multica repo checkout",
		"available read-only as evidence",
		"repository-relative path",
		"## Project Context",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("workbench brief with project resources missing %q\n---\n%s", want, out)
		}
	}
	if strings.Contains(out, "do not attach files or mention local paths") {
		t.Errorf("workbench brief with project resources still forbids mentioning local paths\n---\n%s", out)
	}
}
