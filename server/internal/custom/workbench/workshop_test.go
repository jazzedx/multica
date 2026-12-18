package workbench

import (
	"strings"
	"testing"
)

func TestProjectSystemPromptForStage(t *testing.T) {
	workshop := projectSystemPromptForStage(WorkshopStageID)
	if workshop != workshopSystemPrompt {
		t.Fatalf("docs.workshop should select the workshop prompt")
	}
	for _, want := range []string{"待确认", "（待补充", "JSON"} {
		if !strings.Contains(workshop, want) {
			t.Fatalf("workshop prompt missing %q", want)
		}
	}
	if got := projectSystemPromptForStage("docs.spec"); got != projectSystemPrompt {
		t.Fatalf("other project stages should keep the research prompt")
	}
}
