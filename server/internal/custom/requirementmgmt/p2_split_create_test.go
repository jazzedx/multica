package requirementmgmt

import (
	"strings"
	"testing"
)

func validSplitProposals() []SplitChildProposal {
	return []SplitChildProposal{
		{
			Title:                     "按审批状态筛选并导出订单",
			Level:                     LevelFeatureStory,
			Scope:                     "按审批状态筛选并导出一页订单",
			Exclusions:                []string{"不包含财务对账导出"},
			IndependentAcceptance:     true,
			IndependentDelivery:       true,
			AffectedQualityAttributes: []string{NFRPerformanceEfficiency, NFRSecurity},
			Sources:                   []string{"MAT-001", "BR-001"},
			InvestNote:                "可独立验收、可独立交付",
		},
		{
			Title:                     "导出结果分页下载",
			Level:                     LevelFeatureStory,
			Scope:                     "导出文件可分页下载",
			IndependentAcceptance:     true,
			IndependentDelivery:       true,
			AffectedQualityAttributes: []string{NFRUsability},
			Sources:                   []string{"BR-002"},
		},
	}
}

func TestSplitChildProposalProblemsValid(t *testing.T) {
	if problems := SplitChildProposalProblems(validSplitProposals()); len(problems) != 0 {
		t.Fatalf("valid split proposals problems = %v, want none", problems)
	}
}

func TestSplitChildProposalProblemsRejectsRuleViolations(t *testing.T) {
	proposals := validSplitProposals()
	proposals[0].Title = "订单导出后端接口"
	proposals[0].TechnicalLayer = "后端"
	proposals[0].Sources = nil
	proposals[1].Title = "订单导出后端接口"
	proposals[1].IndependentDelivery = false
	proposals[1].AffectedQualityAttributes = []string{"不可追溯属性"}
	problems := SplitChildProposalProblems(proposals)
	joined := strings.Join(problems, "|")
	for _, want := range []string{"禁止按技术层拆分", "缺少可追溯来源", "重复标题", "INVEST", "不在 L0 NFR 六项"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("problems = %v, want %q", problems, want)
		}
	}
	if got := SplitChildProposalProblems(nil); len(got) != 1 || !strings.Contains(got[0], "至少需要 1 个 L1") {
		t.Fatalf("empty proposals problems = %v", got)
	}
}

func TestSplitChildDescriptionRendersSliceAndTrace(t *testing.T) {
	description := SplitChildDescription("REQ-0241", validSplitProposals()[0])
	for _, want := range []string{
		"# 按审批状态筛选并导出订单",
		"## 范围",
		"按审批状态筛选并导出一页订单",
		"## 排除项",
		"不包含财务对账导出",
		"## 验收要点",
		"INVEST",
		"性能效率、信息安全性",
		"## 来源追溯",
		"父需求 REQ-0241",
		"- 素材：MAT-001",
		"- 知识条目：BR-001",
	} {
		if !strings.Contains(description, want) {
			t.Fatalf("description missing %q:\n%s", want, description)
		}
	}
}

func TestSplitPackageCommentSatisfiesG2SplitPrecheck(t *testing.T) {
	comment := SplitPackageComment(
		"REQ-0241",
		[]string{"支持列表导出"},
		[]string{"不包含财务对账导出"},
		validSplitProposals(),
	)
	for _, want := range []string{
		"<!-- analysis:split requirement=REQ-0241 confirmed=true -->",
		"INVEST 检查结果：通过",
		"受影响质量属性：",
		"按审批状态筛选并导出订单",
		"来源：MAT-001、BR-001",
	} {
		if !strings.Contains(comment, want) {
			t.Fatalf("split comment missing %q:\n%s", want, comment)
		}
	}
	if problems := G2SplitPackageProblems("", []string{comment}, len(validSplitProposals())); len(problems) != 0 {
		t.Fatalf("G2SplitPackageProblems with split comment = %v, want none", problems)
	}
}

func TestSplitChildrenIdempotencyKeyNormalizesTitle(t *testing.T) {
	if SplitChildrenIdempotencyKey("  导出结果分页下载 ") != SplitChildrenIdempotencyKey("导出结果分页下载") {
		t.Fatal("idempotency key should trim and lowercase")
	}
}

func TestSplitChildProposalIssuesAreStructured(t *testing.T) {
	proposals := validSplitProposals()
	proposals[0].Title = "订单导出后端接口"
	proposals[0].TechnicalLayer = "后端"
	proposals[0].Sources = nil
	proposals[1].Title = "订单导出后端接口"
	proposals[1].IndependentDelivery = false
	proposals[1].AffectedQualityAttributes = []string{"不可追溯属性"}
	issues := SplitChildProposalIssues(proposals)
	if len(issues) == 0 {
		t.Fatal("expected structured issues")
	}
	find := func(code string, childIndex int) (SplitChildIssue, bool) {
		for _, issue := range issues {
			if issue.Code == code && issue.ChildIndex != nil && *issue.ChildIndex == childIndex {
				return issue, true
			}
		}
		return SplitChildIssue{}, false
	}
	if issue, ok := find("sources_missing", 0); !ok || issue.Field != "sources" || issue.Message == "" {
		t.Fatalf("missing structured sources issue: %#v", issues)
	}
	if issue, ok := find("technical_layer", 0); !ok || issue.Field != "scope" {
		t.Fatalf("missing structured technical layer issue: %#v", issues)
	}
	if issue, ok := find("title_duplicate", 1); !ok || issue.Field != "title" {
		t.Fatalf("missing structured duplicate title issue: %#v", issues)
	}
	if issue, ok := find("invest_failed", 1); !ok || issue.Field != "acceptance" {
		t.Fatalf("missing structured invest issue: %#v", issues)
	}
	if issue, ok := find("attribute_invalid", 1); !ok || issue.Field != "attributes" {
		t.Fatalf("missing structured attribute issue: %#v", issues)
	}
	messages := make([]string, 0, len(issues))
	for _, issue := range issues {
		messages = append(messages, issue.Message)
	}
	if got := SplitChildProposalProblems(proposals); strings.Join(got, "|") != strings.Join(messages, "|") {
		t.Fatalf("legacy problems = %v, structured messages = %v", got, messages)
	}
	empty := SplitChildProposalIssues(nil)
	if len(empty) != 1 || empty[0].Code != "children_empty" {
		t.Fatalf("empty proposals issues = %#v", empty)
	}
}
