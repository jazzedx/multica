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
	for _, want := range []string{"待确认", "（待补充", "JSON", "变更说明", "用户手册", "验收清单", "上线/交付公告", "不得编造", "对外项目总结", "04 复盘归档", "不得复制归档"} {
		if !strings.Contains(workshop, want) {
			t.Fatalf("workshop prompt missing %q", want)
		}
	}
	if got := projectSystemPromptForStage("docs.spec"); got != projectSystemPrompt {
		t.Fatalf("other project stages should keep the research prompt")
	}
	arch := projectSystemPromptForStage(ArchitectureStageID)
	if arch != architectureSystemPrompt {
		t.Fatalf("docs.architecture should select the 4A architecture prompt")
	}
	for _, want := range []string{"业务架构", "应用架构", "数据架构", "技术架构", "待确认", "保留"} {
		if !strings.Contains(arch, want) {
			t.Fatalf("architecture prompt missing %q", want)
		}
	}
}
