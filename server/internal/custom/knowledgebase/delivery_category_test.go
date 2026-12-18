package knowledgebase

import (
	"strings"
	"testing"
)

func TestDeliveryTrainingStageCategory(t *testing.T) {
	if !ValidStageCategory(StageCategoryDeliveryTraining) {
		t.Fatalf("交付与培训 should be a valid stage category")
	}
	for _, category := range []string{
		StageCategoryPRD,
		StageCategoryUED,
		StageCategoryArchitecture,
		StageCategoryContract,
		StageCategoryStageExchange,
		StageCategoryBusinessExchange,
		StageCategoryOther,
	} {
		if !ValidStageCategory(category) {
			t.Fatalf("existing category %q should remain valid", category)
		}
	}
	if ValidStageCategory("未知分类") {
		t.Fatalf("unknown category must stay invalid")
	}
}

func TestBuildAndParseDeliveryTrainingStageDoc(t *testing.T) {
	title, content, err := BuildStageDoc(StageInput{
		Title:               "用户操作手册 - 项目一",
		Project:             "项目一",
		RelatedRequirements: []string{"REQ-0241"},
		Category:            StageCategoryDeliveryTraining,
		VersionNote:         "AI 草稿 · v1",
		SourceKnowledgeIDs:  []string{"BR-001"},
		Body:                "## 一、适用角色与权限\n- 门店店长\n",
	})
	if err != nil {
		t.Fatalf("BuildStageDoc failed: %v", err)
	}
	if title != "用户操作手册 - 项目一" {
		t.Fatalf("unexpected title %q", title)
	}
	if !strings.Contains(content, "- 文档类型：交付与培训") {
		t.Fatalf("content missing new category: %q", content)
	}
	parsed := ParseStageDoc(title, content)
	if parsed.Category != StageCategoryDeliveryTraining {
		t.Fatalf("parsed category = %q, want %q", parsed.Category, StageCategoryDeliveryTraining)
	}
	if len(parsed.Issues) != 0 {
		t.Fatalf("unexpected parse issues: %v", parsed.Issues)
	}
}
