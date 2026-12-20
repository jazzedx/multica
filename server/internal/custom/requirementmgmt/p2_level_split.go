package requirementmgmt

import (
	"fmt"
	"strings"
)

// MULT-149 P2: requirement hierarchy (L0 package → L1 Feature/Story → L2 Task),
// the L0→L1 split rules and the G2 split sign-off checks.

const (
	LevelEpic         = "L0"
	LevelFeatureStory = "L1"
	LevelTask         = "L2"

	RequirementLevelPropertyName = "需求层级"
	OptionLevelEpic              = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0d"
	OptionLevelFeatureStory      = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0e"
	OptionLevelTask              = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0f"

	NFRFunctionalSuitability = "功能性"
	NFRPerformanceEfficiency = "性能效率"
	NFRCompatibility         = "兼容性"
	NFRUsability             = "易用性"
	NFRReliability           = "可靠性"
	NFRSecurity              = "信息安全性"
)

var requirementLevelLabels = map[string]string{
	LevelEpic:         "L0 包需求",
	LevelFeatureStory: "L1 Feature/Story",
	LevelTask:         "L2 Task",
}

var requiredNFRs = []string{
	NFRFunctionalSuitability,
	NFRPerformanceEfficiency,
	NFRCompatibility,
	NFRUsability,
	NFRReliability,
	NFRSecurity,
}

// RequiredNFRs returns the six quality attributes fixed at L0 and inherited by L1.
func RequiredNFRs() []string {
	return append([]string{}, requiredNFRs...)
}

// ValidRequirementLevel reports whether level is one of L0/L1/L2.
func ValidRequirementLevel(level string) bool {
	_, ok := requirementLevelLabels[strings.TrimSpace(level)]
	return ok
}

// RequirementLevelLabel returns the display label of a requirement level.
func RequirementLevelLabel(level string) string {
	return requirementLevelLabels[strings.TrimSpace(level)]
}

// SplitChild is one L1 Feature/Story proposed by an L0 split.
type SplitChild struct {
	Title                     string   `json:"title"`
	Level                     string   `json:"level"`
	Scope                     string   `json:"scope"`
	Exclusions                []string `json:"exclusions"`
	IndependentAcceptance     bool     `json:"independentAcceptance"`
	IndependentDelivery       bool     `json:"independentDelivery"`
	AffectedQualityAttributes []string `json:"affectedQualityAttributes"`
	TechnicalLayer            string   `json:"technicalLayer,omitempty"`
}

// PackageSplitInput is the G2 split package for one L0 requirement.
type PackageSplitInput struct {
	RootLevel  string       `json:"rootLevel"`
	Scope      string       `json:"scope"`
	Exclusions []string     `json:"exclusions"`
	NFRs       []string     `json:"nfrs"`
	Children   []SplitChild `json:"children"`
}

// G2SplitSignoff records the two G2 split sign-off items on the L0 issue.
type G2SplitSignoff struct {
	SplitListConfirmed bool `json:"splitListConfirmed"`
	INVESTChecked      bool `json:"investChecked"`
}

var technicalLayerKeywords = []string{
	"前端", "后端", "数据库", "服务端", "接口层", "UI层", "API层", "测试层", "运维层", "中间件",
}

func technicalLayerSplit(child SplitChild) bool {
	if strings.TrimSpace(child.TechnicalLayer) != "" {
		return true
	}
	text := child.Title + " " + child.Scope
	for _, keyword := range technicalLayerKeywords {
		if strings.Contains(text, keyword) {
			return true
		}
	}
	return false
}

// SplitProblems validates an L0→L1 split: every L1 is a vertical slice that can
// be accepted and delivered independently, technical-layer splitting is
// rejected, L0 carries the six NFRs and every L1 inherits affected attributes.
func SplitProblems(input PackageSplitInput) []string {
	problems := []string{}
	if strings.TrimSpace(input.RootLevel) != LevelEpic {
		problems = append(problems, "L0 拆分根需求层级必须为 L0")
	}
	if strings.TrimSpace(input.Scope) == "" {
		problems = append(problems, "G2 拆分需要明确范围")
	}
	if len(input.Exclusions) == 0 {
		problems = append(problems, "G2 拆分需要明确排除项")
	}
	missingNFRs := []string{}
	for _, nfr := range requiredNFRs {
		if !containsString(input.NFRs, nfr) {
			missingNFRs = append(missingNFRs, nfr)
		}
	}
	if len(missingNFRs) > 0 {
		problems = append(problems, fmt.Sprintf("L0 必须填写 NFR 六项，缺少：%s", strings.Join(missingNFRs, "、")))
	}
	if len(input.Children) == 0 {
		problems = append(problems, "G2 至少拆出 1 个 L1 子 Issue")
	}
	for _, child := range input.Children {
		problems = append(problems, splitChildProblems(child, input.NFRs)...)
	}
	return problems
}

// splitChildProblems validates one L1 child against the vertical-slice split
// rules; nfrs is the L0 NFR set the child's attributes must be drawn from.
func splitChildProblems(child SplitChild, nfrs []string) []string {
	problems := []string{}
	title := strings.TrimSpace(child.Title)
	if title == "" {
		return append(problems, "L1 子项标题不能为空")
	}
	if strings.TrimSpace(child.Level) != LevelFeatureStory {
		problems = append(problems, fmt.Sprintf("子项「%s」层级必须为 L1 Feature/Story", title))
	}
	if !child.IndependentAcceptance || !child.IndependentDelivery {
		problems = append(problems, fmt.Sprintf("子项「%s」不满足 INVEST：必须可独立验收、可独立交付", title))
	}
	if technicalLayerSplit(child) {
		problems = append(problems, fmt.Sprintf("禁止按技术层拆分「%s」", title))
	}
	attributes := child.AffectedQualityAttributes
	if len(attributes) == 0 {
		problems = append(problems, fmt.Sprintf("L1「%s」必须标注继承的受影响质量属性", title))
	}
	for _, attribute := range attributes {
		if !containsString(requiredNFRs, attribute) || !containsString(nfrs, attribute) {
			problems = append(problems, fmt.Sprintf("L1「%s」的受影响质量属性「%s」不在 L0 NFR 六项内", title, attribute))
		}
	}
	return problems
}

// G2SplitProblems validates the split plus the G2 sign-off items (split list
// and INVEST check result) recorded on the L0 issue.
func G2SplitProblems(input PackageSplitInput, signoff G2SplitSignoff) []string {
	problems := SplitProblems(input)
	if !signoff.SplitListConfirmed {
		problems = append(problems, "G2 未签认拆分清单")
	}
	if !signoff.INVESTChecked {
		problems = append(problems, "G2 未记录 INVEST 检查结果")
	}
	return problems
}

// G2SplitPackageProblems validates the L0→L1 split package recorded on the
// workload before G2 is signed off: the split list exists, the INVEST check
// result is recorded and the L0 NFR six items are inherited.
func G2SplitPackageProblems(description string, timeline []string, childCount int) []string {
	problems := []string{}
	if childCount < 1 {
		problems = append(problems, "G2 预检：L0 尚未拆出 L1 子 Issue（拆分清单为空）")
	}
	combined := description + "\n" + strings.Join(timeline, "\n")
	lower := strings.ToLower(combined)
	if !strings.Contains(lower, "invest") {
		problems = append(problems, "G2 预检：L0 缺少 INVEST 检查结果")
	}
	missingNFRs := []string{}
	for _, nfr := range requiredNFRs {
		if !strings.Contains(combined, nfr) {
			missingNFRs = append(missingNFRs, nfr)
		}
	}
	if len(missingNFRs) > 0 {
		problems = append(problems, fmt.Sprintf("G2 预检：L0 缺少 NFR 六项中的：%s", strings.Join(missingNFRs, "、")))
	}
	if !strings.Contains(combined, "受影响质量属性") {
		problems = append(problems, "G2 预检：缺少 L1 继承的受影响质量属性说明")
	}
	return problems
}

// RequirementLevelProperties returns the seeded requirement level options.
func RequirementLevelOptionNames() map[string]string {
	return map[string]string{
		OptionLevelEpic:         requirementLevelLabels[LevelEpic],
		OptionLevelFeatureStory: requirementLevelLabels[LevelFeatureStory],
		OptionLevelTask:         requirementLevelLabels[LevelTask],
	}
}
