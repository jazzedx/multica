package knowledgebase

import (
	"strings"
	"testing"
)

func TestResearchDeliverableStageCategories(t *testing.T) {
	for _, category := range []string{StageCategoryResearchReport, StageCategoryMeetingNotes} {
		if !ValidStageCategory(category) {
			t.Fatalf("%q should be a valid stage category", category)
		}
	}
	for _, category := range []string{
		StageCategoryPRD,
		StageCategoryUED,
		StageCategoryArchitecture,
		StageCategoryContract,
		StageCategoryStageExchange,
		StageCategoryBusinessExchange,
		StageCategoryDeliveryTraining,
		StageCategoryOther,
	} {
		if !ValidStageCategory(category) {
			t.Fatalf("existing category %q should remain valid", category)
		}
	}
}

func TestBuildAndParseResearchDeliverableStageDoc(t *testing.T) {
	for _, category := range []string{StageCategoryResearchReport, StageCategoryMeetingNotes} {
		title, content, err := BuildStageDoc(StageInput{
			Title:               "调研成稿 - 项目一",
			Project:             "项目一",
			RelatedRequirements: []string{"MULT-101"},
			Category:            category,
			VersionNote:         "AI 草稿 · v1",
			SourceKnowledgeIDs:  []string{"BR-001"},
			Body:                "## 三、关键发现\n- 门店可申请超期特批（来源：BR-001，已确认）\n",
		})
		if err != nil {
			t.Fatalf("BuildStageDoc failed: %v", err)
		}
		if !strings.Contains(content, "- 文档类型："+category) {
			t.Fatalf("content missing category %q: %q", category, content)
		}
		parsed := ParseStageDoc(title, content)
		if parsed.Category != category {
			t.Fatalf("parsed category = %q, want %q", parsed.Category, category)
		}
		if len(parsed.Issues) != 0 {
			t.Fatalf("unexpected parse issues for %q: %v", category, parsed.Issues)
		}
	}
}
