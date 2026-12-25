package knowledgebase

import (
	"strings"
	"testing"
)

func TestResearchDeliverableStageCategories(t *testing.T) {
	for _, category := range []string{StageCategoryResearchReport, StageCategoryMeetingNotes, StageCategoryFollowUp} {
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
	for _, category := range []string{StageCategoryResearchReport, StageCategoryMeetingNotes, StageCategoryFollowUp} {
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

func TestParseFollowUpStageDocHeader(t *testing.T) {
	content := strings.Join([]string{
		"- 项目：华东仓储 WMS 升级",
		"- 关联需求：MULT-101",
		"- 文档类型：追问清单",
		"- 状态/版本说明：v1 · 未回答 1 / 已回答 0",
		"- 来源知识条目：BP-001",
		"- 生成日期：2026-12-25",
		"- 生成时素材：MAT-001",
		"",
		"## 正文",
		"",
		"- [ ] P-01 · 缺失项 · 关于「业务流程（AS-IS） · 核心业务流程」：目前核心业务流程是怎么做的？",
		"",
	}, "\n")
	parsed := ParseStageDoc("追问清单 - 华东仓储 WMS 升级", content)
	if parsed.Category != StageCategoryFollowUp {
		t.Fatalf("parsed category = %q, want %q", parsed.Category, StageCategoryFollowUp)
	}
	if len(parsed.Issues) != 0 {
		t.Fatalf("unexpected parse issues: %v", parsed.Issues)
	}
	if parsed.Project != "华东仓储 WMS 升级" {
		t.Fatalf("parsed project = %q", parsed.Project)
	}
	if len(parsed.RelatedRequirements) != 1 || parsed.RelatedRequirements[0] != "MULT-101" {
		t.Fatalf("parsed related requirements = %v", parsed.RelatedRequirements)
	}
	if len(parsed.SourceKnowledgeIDs) != 1 || parsed.SourceKnowledgeIDs[0] != "BP-001" {
		t.Fatalf("parsed source knowledge = %v", parsed.SourceKnowledgeIDs)
	}
}
