package requirementmgmt

import (
	"fmt"
	"strings"
)

// MULT-159: L0→L1 Epic split confirmation and batch child-Issue creation
// contract. The docs workbench asks the analysis assistant for L1 suggestions,
// the human edits/confirms them on the G2 card, and the confirm action persists
// a split package comment on the L0 issue before the batch create endpoint
// materialises the L1 child issues (parent link + 需求 label + 需求层级=L1).

// SplitChildProposal is one edited L1 suggestion the G2 card sends for
// validation and child-Issue creation. Sources are the MAT-/knowledge IDs the
// suggestion was traced to.
type SplitChildProposal struct {
	Title                     string   `json:"title"`
	Level                     string   `json:"level"`
	Scope                     string   `json:"scope,omitempty"`
	Exclusions                []string `json:"exclusions,omitempty"`
	IndependentAcceptance     bool     `json:"independentAcceptance"`
	IndependentDelivery       bool     `json:"independentDelivery"`
	AffectedQualityAttributes []string `json:"affectedQualityAttributes,omitempty"`
	TechnicalLayer            string   `json:"technicalLayer,omitempty"`
	Sources                   []string `json:"sources,omitempty"`
	InvestNote                string   `json:"investNote,omitempty"`
}

func (p SplitChildProposal) splitChild() SplitChild {
	return SplitChild{
		Title:                     p.Title,
		Level:                     p.Level,
		Scope:                     p.Scope,
		Exclusions:                p.Exclusions,
		IndependentAcceptance:     p.IndependentAcceptance,
		IndependentDelivery:       p.IndependentDelivery,
		AffectedQualityAttributes: p.AffectedQualityAttributes,
		TechnicalLayer:            p.TechnicalLayer,
	}
}

// SplitChildProposalItemProblems validates one proposal on its own: the
// vertical L1 split rules plus a non-empty traceable source list.
func SplitChildProposalItemProblems(proposal SplitChildProposal) []string {
	problems := splitChildProblems(proposal.splitChild(), requiredNFRs)
	title := strings.TrimSpace(proposal.Title)
	if len(nonEmptyStrings(proposal.Sources)) == 0 {
		problems = append(problems, fmt.Sprintf("L1「%s」缺少可追溯来源（素材/知识条目 ID）", title))
	}
	return problems
}

// SplitChildProposalProblems validates the G2 card's editable split list
// before batch creation: each child must satisfy the vertical L1 split rules,
// cite at least one source, and have a unique title (repeated clicks match on
// title for idempotency).
func SplitChildProposalProblems(children []SplitChildProposal) []string {
	if len(children) == 0 {
		return []string{"拆分清单至少需要 1 个 L1 子项"}
	}
	problems := []string{}
	seen := map[string]bool{}
	for _, proposal := range children {
		title := strings.TrimSpace(proposal.Title)
		problems = append(problems, SplitChildProposalItemProblems(proposal)...)
		if title != "" {
			key := strings.ToLower(title)
			if seen[key] {
				problems = append(problems, fmt.Sprintf("拆分清单存在重复标题「%s」", title))
			}
			seen[key] = true
		}
	}
	return problems
}

func splitSourcesByKind(sources []string) (materials, knowledge []string) {
	for _, source := range nonEmptyStrings(sources) {
		if strings.HasPrefix(strings.ToUpper(source), "MAT-") {
			materials = append(materials, source)
		} else {
			knowledge = append(knowledge, source)
		}
	}
	return materials, knowledge
}

// SplitChildDescription renders the L1 child Issue body: its slice scope,
// exclusions, INVEST acceptance, inherited affected quality attributes and a
// source-trace section pointing back to the L0 requirement.
func SplitChildDescription(parentRequirementID string, proposal SplitChildProposal) string {
	var b strings.Builder
	title := strings.TrimSpace(proposal.Title)
	scope := strings.TrimSpace(proposal.Scope)
	exclusions := nonEmptyStrings(proposal.Exclusions)
	attributes := nonEmptyStrings(proposal.AffectedQualityAttributes)
	parent := strings.TrimSpace(parentRequirementID)

	b.WriteString(fmt.Sprintf("# %s\n", title))
	b.WriteString("\n## 范围\n\n")
	if scope == "" {
		b.WriteString("- 待补充\n")
	} else {
		b.WriteString("- " + scope + "\n")
	}
	b.WriteString("\n## 排除项\n\n")
	if len(exclusions) == 0 {
		b.WriteString("- 无\n")
	} else {
		for _, exclusion := range exclusions {
			b.WriteString("- " + exclusion + "\n")
		}
	}
	b.WriteString("\n## 验收要点\n\n")
	b.WriteString("- 满足 INVEST：可独立验收、可独立交付\n")
	if len(attributes) > 0 {
		b.WriteString("- 继承 L0 的受影响质量属性：" + strings.Join(attributes, "、") + "\n")
	}
	b.WriteString("\n## 来源追溯\n\n")
	b.WriteString("- 来源：L0 拆分")
	if parent != "" {
		b.WriteString("（父需求 " + parent + "）")
	}
	b.WriteString("\n")
	materials, knowledge := splitSourcesByKind(proposal.Sources)
	if len(materials) > 0 {
		b.WriteString("- 素材：" + strings.Join(materials, "、") + "\n")
	}
	if len(knowledge) > 0 {
		b.WriteString("- 知识条目：" + strings.Join(knowledge, "、") + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// SplitPackageComment renders the confirmed L0 split package comment. It
// records the human-confirmed split list, NFR six items, INVEST result and
// inherited affected quality attributes so G2 split precheck can see them on
// the L0 timeline.
func SplitPackageComment(requirementID string, scope, exclusions []string, children []SplitChildProposal) string {
	id := strings.TrimSpace(requirementID)
	scopeItems := nonEmptyStrings(scope)
	exclusionItems := nonEmptyStrings(exclusions)
	allAttributes := []string{}
	for _, child := range children {
		for _, attribute := range nonEmptyStrings(child.AffectedQualityAttributes) {
			if !containsString(allAttributes, attribute) {
				allAttributes = append(allAttributes, attribute)
			}
		}
	}
	lines := []string{
		"/note",
		fmt.Sprintf("<!-- analysis:split requirement=%s confirmed=true -->", id),
		"",
		"L0→L1 拆分清单已由人工确认：",
		"",
		"- 范围：" + fallbackJoin(scopeItems, "待补充"),
		"- 排除项：" + fallbackJoin(exclusionItems, "无"),
		"- NFR 六项：" + strings.Join(requiredNFRs, "、"),
		"- INVEST 检查结果：通过（每条 L1 可独立验收、可独立交付）",
		"- 受影响质量属性：" + fallbackJoin(allAttributes, "功能性"),
		"- L1 子项：",
	}
	for _, child := range children {
		title := strings.TrimSpace(child.Title)
		if title == "" {
			title = "待补充"
		}
		detail := []string{}
		if scope := strings.TrimSpace(child.Scope); scope != "" {
			detail = append(detail, "范围："+scope)
		}
		if attributes := nonEmptyStrings(child.AffectedQualityAttributes); len(attributes) > 0 {
			detail = append(detail, "受影响质量属性："+strings.Join(attributes, "、"))
		}
		if sources := nonEmptyStrings(child.Sources); len(sources) > 0 {
			detail = append(detail, "来源："+strings.Join(sources, "、"))
		}
		line := "  - " + title
		if len(detail) > 0 {
			line += "（" + strings.Join(detail, "；") + "）"
		}
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}

func fallbackJoin(values []string, fallback string) string {
	cleaned := nonEmptyStrings(values)
	if len(cleaned) == 0 {
		return fallback
	}
	return strings.Join(cleaned, "、")
}

// SplitChildrenIdempotencyKey is the title match key used to avoid creating a
// second child issue when the user clicks create again.
func SplitChildrenIdempotencyKey(title string) string {
	return strings.ToLower(strings.TrimSpace(title))
}
