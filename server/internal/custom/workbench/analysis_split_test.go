package workbench

import (
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
)

func analysisFactsForSplit() analysisFacts {
	return analysisFacts{
		materials:     []analysisMaterialFact{{ID: "MAT-001", Name: "访谈纪要", Found: true}},
		knowledge:     []analysisKnowledgeFact{{ID: "BR-001", Title: "导出规则", Status: "已确认", Found: true}},
		openQuestions: []analysisKnowledgeFact{{ID: "OQ-001", Title: "导出字段", Status: "待确认", Found: true}},
	}
}

func TestValidateSplitSuggestionsKeepsTraceableVerticalSuggestions(t *testing.T) {
	raw := []requirementmgmt.SplitChildProposal{
		{
			Title:                     "按审批状态筛选并导出订单",
			Level:                     requirementmgmt.LevelFeatureStory,
			Scope:                     "按审批状态筛选并导出一页订单",
			IndependentAcceptance:     true,
			IndependentDelivery:       true,
			AffectedQualityAttributes: []string{requirementmgmt.NFRPerformanceEfficiency},
			Sources:                   []string{"MAT-001", "BR-001"},
			InvestNote:                "可独立验收、可独立交付",
		},
		{
			Title:                     "导出结果分页下载",
			Level:                     requirementmgmt.LevelFeatureStory,
			Scope:                     "导出文件可分页下载",
			IndependentAcceptance:     true,
			IndependentDelivery:       true,
			AffectedQualityAttributes: []string{requirementmgmt.NFRSecurity},
			Sources:                   []string{"OQ-001"},
		},
		{
			Title:                     "订单导出后端接口",
			Level:                     requirementmgmt.LevelFeatureStory,
			TechnicalLayer:            "后端",
			IndependentAcceptance:     true,
			IndependentDelivery:       true,
			AffectedQualityAttributes: []string{requirementmgmt.NFRSecurity},
			Sources:                   []string{"MAT-001"},
		},
		{
			Title:                     "无来源依据的拆分",
			Level:                     requirementmgmt.LevelFeatureStory,
			IndependentAcceptance:     true,
			IndependentDelivery:       true,
			AffectedQualityAttributes: []string{requirementmgmt.NFRSecurity},
			Sources:                   []string{"MAT-999"},
		},
	}
	valid, problems := validateSplitSuggestions(analysisFactsForSplit(), raw)
	if len(valid) != 2 {
		t.Fatalf("valid suggestions = %+v, want 2", valid)
	}
	if valid[0].Title != "按审批状态筛选并导出订单" || valid[1].Title != "导出结果分页下载" {
		t.Fatalf("valid suggestions order/titles = %+v", valid)
	}
	joined := strings.Join(problems, "|")
	for _, want := range []string{"禁止按技术层拆分", "不存在的来源：MAT-999"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("split problems = %v, want %q", problems, want)
		}
	}
}

func TestParseAnalysisExtrasSplitSuggestions(t *testing.T) {
	raw := `{"reply":"建议拆分为两个 L1。","splitSuggestions":[` +
		`{"title":"按审批状态筛选并导出订单","level":"L1","scope":"按状态筛选导出","exclusions":["不包含对账"],"independentAcceptance":true,"independentDelivery":true,"affectedQualityAttributes":["性能效率"],"sources":["MAT-001","BR-001"],"investNote":"可独立验收"},` +
		`{"title":"导出结果分页下载","level":"L1","independentAcceptance":true,"independentDelivery":true,"affectedQualityAttributes":["易用性"],"sources":["BR-001"]}]}`
	extras := parseAnalysisExtras(raw, analysisFacts{}, "", promptTruncation{})
	if len(extras.SplitSuggestions) != 2 {
		t.Fatalf("split suggestions = %+v, want 2", extras.SplitSuggestions)
	}
	if extras.SplitSuggestions[0].InvestNote != "可独立验收" || len(extras.SplitSuggestions[0].Exclusions) != 1 {
		t.Fatalf("first split suggestion = %+v", extras.SplitSuggestions[0])
	}
	if len(extras.SplitSuggestions[1].Sources) != 1 || extras.SplitSuggestions[1].Sources[0] != "BR-001" {
		t.Fatalf("second split suggestion sources = %+v", extras.SplitSuggestions[1])
	}
}

func TestAnalysisSystemPromptAsksForSplitSuggestions(t *testing.T) {
	for _, want := range []string{
		"splitSuggestions", "L0", "L1 Feature/Story", "INVEST", "受影响质量属性", "范围确认卡",
		"功能性", "性能效率", "兼容性", "易用性", "可靠性", "信息安全性",
	} {
		if !containsSubstring(analysisSystemPrompt, want) {
			t.Fatalf("analysis system prompt missing %q", want)
		}
	}
	if containsSubstring(analysisSystemPrompt, `"splitSuggestions" 不是可选`) {
		t.Fatal("unexpected prompt text")
	}
}
