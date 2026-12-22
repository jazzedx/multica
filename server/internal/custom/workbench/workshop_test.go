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
	// docs.spec free-form Q&A uses the Q&A prompt; the PRD/UED draft prompts
	// are selected independently by the spec_draft intent (prepareSpecDraftPlan).
	spec := projectSystemPromptForStage("docs.spec")
	if spec != projectSystemPrompt {
		t.Fatalf("docs.spec should fall back to the generic project Q&A prompt")
	}
	for _, want := range []string{"\"reply\"", "grounded", "suggestedQuestions"} {
		if !strings.Contains(spec, want) {
			t.Fatalf("docs.spec Q&A prompt missing %q", want)
		}
	}
	for _, unwanted := range []string{"Given-When-Then", "核心流程", "异常流", "非功能六项"} {
		if strings.Contains(spec, unwanted) {
			t.Fatalf("docs.spec Q&A prompt must not contain PRD draft marker %q", unwanted)
		}
	}
	if got := projectSystemPromptForStage("docs.other"); got != projectSystemPrompt {
		t.Fatalf("other project stages should keep the research prompt")
	}
	report := projectSystemPromptForStage(ResearchReportStageID)
	if report != researchReportSystemPrompt {
		t.Fatalf("research.report should select the research report prompt")
	}
	for _, want := range []string{"调研成稿", "MAT-", "待确认", "待补充", "不得编造", "建议补充的业务知识", "JSON"} {
		if !strings.Contains(report, want) {
			t.Fatalf("research report prompt missing %q", want)
		}
	}
	meeting := projectSystemPromptForStage(ResearchMeetingStageID)
	if meeting != researchMeetingSystemPrompt {
		t.Fatalf("research.meeting should select the research meeting prompt")
	}
	for _, want := range []string{"会议纪要", "议题", "结论与决议", "待办与责任人", "待确认问题", "会议总结", "MAT-", "待确认", "不得编造"} {
		if !strings.Contains(meeting, want) {
			t.Fatalf("research meeting prompt missing %q", want)
		}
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
