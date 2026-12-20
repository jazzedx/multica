package workbench

import (
	"fmt"
	"strings"

	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
)

// MULT-159: server-side validation of AI-proposed L0→L1 split suggestions.
// The model may only propose; a suggestion survives only when it satisfies the
// vertical-slice split rules and every cited source exists in the analysis
// package the model was given.

func (a analysisFacts) knownSourceIDs() map[string]bool {
	known := map[string]bool{}
	for _, material := range a.materials {
		if material.Found {
			known[strings.ToUpper(strings.TrimSpace(material.ID))] = true
		}
	}
	for _, entry := range a.knowledge {
		if entry.Found {
			known[strings.ToUpper(strings.TrimSpace(entry.ID))] = true
		}
	}
	for _, entry := range a.openQuestions {
		if entry.Found {
			known[strings.ToUpper(strings.TrimSpace(entry.ID))] = true
		}
	}
	return known
}

func normalizeSplitProposal(proposal requirementmgmt.SplitChildProposal) requirementmgmt.SplitChildProposal {
	proposal.Title = strings.TrimSpace(proposal.Title)
	proposal.Level = strings.TrimSpace(proposal.Level)
	proposal.Scope = strings.TrimSpace(proposal.Scope)
	proposal.TechnicalLayer = strings.TrimSpace(proposal.TechnicalLayer)
	proposal.InvestNote = strings.TrimSpace(proposal.InvestNote)
	proposal.Exclusions = trimStringList(proposal.Exclusions)
	proposal.AffectedQualityAttributes = trimStringList(proposal.AffectedQualityAttributes)
	proposal.Sources = trimStringList(proposal.Sources)
	return proposal
}

func trimStringList(values []string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

// validateSplitSuggestions keeps only suggestions that pass the split rules,
// are sourced from the facts, and have unique titles; rejected suggestions
// contribute one problem line each reason.
func validateSplitSuggestions(
	facts analysisFacts,
	proposals []requirementmgmt.SplitChildProposal,
) ([]requirementmgmt.SplitChildProposal, []string) {
	known := facts.knownSourceIDs()
	valid := make([]requirementmgmt.SplitChildProposal, 0, len(proposals))
	problems := []string{}
	seen := map[string]bool{}
	for _, raw := range proposals {
		proposal := normalizeSplitProposal(raw)
		if proposal.Title == "" {
			continue
		}
		itemProblems := requirementmgmt.SplitChildProposalItemProblems(proposal)
		unknown := []string{}
		for _, source := range proposal.Sources {
			key := strings.ToUpper(strings.TrimSpace(source))
			if key != "" && !known[key] {
				unknown = append(unknown, source)
			}
		}
		if len(unknown) > 0 {
			itemProblems = append(itemProblems, fmt.Sprintf(
				"L1「%s」引用了分析包中不存在的来源：%s", proposal.Title, strings.Join(unknown, "、"),
			))
		}
		titleKey := strings.ToLower(proposal.Title)
		if seen[titleKey] {
			itemProblems = append(itemProblems, fmt.Sprintf("L1「%s」标题重复", proposal.Title))
		}
		seen[titleKey] = true
		if len(itemProblems) > 0 {
			for _, problem := range itemProblems {
				problems = append(problems, "拆分建议："+problem)
			}
			continue
		}
		valid = append(valid, proposal)
	}
	return valid, problems
}
