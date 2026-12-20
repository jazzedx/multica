package requirementmgmt

import (
	"strings"
	"testing"
)

func validSplitInput() PackageSplitInput {
	return PackageSplitInput{
		RootLevel:  LevelEpic,
		Scope:      "订单导出能力支持按审批状态筛选",
		Exclusions: []string{"不包含财务对账导出"},
		NFRs:       RequiredNFRs(),
		Children: []SplitChild{
			{
				Title:                     "按审批状态筛选并导出订单",
				Level:                     LevelFeatureStory,
				IndependentAcceptance:     true,
				IndependentDelivery:       true,
				AffectedQualityAttributes: []string{NFRPerformanceEfficiency, NFRSecurity},
			},
			{
				Title:                     "导出结果分页下载",
				Level:                     LevelFeatureStory,
				IndependentAcceptance:     true,
				IndependentDelivery:       true,
				AffectedQualityAttributes: []string{NFRUsability},
			},
		},
	}
}

func TestSplitProblemsValid(t *testing.T) {
	if got := SplitProblems(validSplitInput()); len(got) != 0 {
		t.Fatalf("valid split problems = %v, want none", got)
	}
	if got := G2SplitProblems(validSplitInput(), G2SplitSignoff{SplitListConfirmed: true, INVESTChecked: true}); len(got) != 0 {
		t.Fatalf("valid G2 split problems = %v, want none", got)
	}
}

func TestSplitProblemsRejectsMissingScopeExclusionsAndNFR(t *testing.T) {
	input := validSplitInput()
	input.Scope = " "
	input.Exclusions = nil
	input.NFRs = []string{NFRPerformanceEfficiency}
	problems := SplitProblems(input)
	if len(problems) < 3 {
		t.Fatalf("problems = %v, want scope/exclusions/NFR problems", problems)
	}
}

func TestSplitProblemsRejectsTechnicalLayerAndNonVerticalChildren(t *testing.T) {
	input := validSplitInput()
	input.Children[0].Title = "订单导出后端接口"
	input.Children[0].TechnicalLayer = "后端"
	input.Children[1].IndependentDelivery = false
	input.Children[1].AffectedQualityAttributes = nil
	problems := SplitProblems(input)
	if !hasProblemContaining(problems, "禁止按技术层拆分") {
		t.Fatalf("problems = %v, want technical layer problem", problems)
	}
	if !hasProblemContaining(problems, "INVEST") {
		t.Fatalf("problems = %v, want INVEST problem", problems)
	}
	if !hasProblemContaining(problems, "受影响质量属性") {
		t.Fatalf("problems = %v, want quality attribute problem", problems)
	}
}

func TestSplitProblemsRejectsL2AsL1ChildAndUnknownNFR(t *testing.T) {
	input := validSplitInput()
	input.Children[0].Level = LevelTask
	input.Children[1].AffectedQualityAttributes = []string{"不可追溯属性"}
	problems := SplitProblems(input)
	if !hasProblemContaining(problems, "L1") {
		t.Fatalf("problems = %v, want L1 level problem", problems)
	}
	if !hasProblemContaining(problems, "不在 L0 NFR 六项") {
		t.Fatalf("problems = %v, want inherited NFR problem", problems)
	}
}

func TestG2SplitProblemsRequiresSignoffItems(t *testing.T) {
	problems := G2SplitProblems(validSplitInput(), G2SplitSignoff{})
	if !hasProblemContaining(problems, "拆分清单") {
		t.Fatalf("problems = %v, want split list signoff", problems)
	}
	if !hasProblemContaining(problems, "INVEST") {
		t.Fatalf("problems = %v, want INVEST signoff", problems)
	}
}

func TestG2SplitPackageProblems(t *testing.T) {
	description := "范围：导出；排除项：对账；NFR：功能性、性能效率、兼容性、易用性、可靠性、信息安全性；INVEST 检查通过；L1 继承受影响质量属性：性能效率、信息安全性"
	contents := []string{"G2 范围确认记录"}
	if problems := G2SplitPackageProblems(description, contents, 2); len(problems) != 0 {
		t.Fatalf("valid G2 split package problems = %v", problems)
	}
	problems := G2SplitPackageProblems("范围：导出", nil, 0)
	joined := strings.Join(problems, "|")
	for _, want := range []string{"拆分清单", "INVEST", "NFR", "受影响质量属性"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("problems = %v, want %q", problems, want)
		}
	}
}

func TestRequirementLevelLabelAndOptions(t *testing.T) {
	if !ValidRequirementLevel(LevelEpic) || !ValidRequirementLevel(LevelFeatureStory) || !ValidRequirementLevel(LevelTask) {
		t.Fatal("known levels must validate")
	}
	if ValidRequirementLevel("L9") {
		t.Fatal("unknown level must not validate")
	}
	if got := len(RequiredNFRs()); got != 6 {
		t.Fatalf("required NFR count = %d, want 6", got)
	}
}

func hasProblemContaining(problems []string, want string) bool {
	for _, problem := range problems {
		if strings.Contains(problem, want) {
			return true
		}
	}
	return false
}
