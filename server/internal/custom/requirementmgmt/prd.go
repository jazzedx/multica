package requirementmgmt

import (
	"regexp"
	"sort"
	"strings"
)

// MULT-100 G3 PRD precheck.
//
// It keeps the existing PRDApprovalProblems contract (at least one REQ block
// and every REQ has a verifiable acceptance criterion) and adds rule coverage
// and unknown-reference checks so the generated PRD draft and the human gate
// agree on what "ready for G3" means:
//
//   - every confirmed BR-* rule must be referenced by a REQ block;
//   - every asset ID mentioned by the PRD must resolve to a knowledge entry
//     or a material.
//
// Pending knowledge and unresolved OQ stay listed on the review card as
// risks rather than blocking the gate.

var prdAssetIDPattern = regexp.MustCompile(`(?i)[A-Z]{2,5}-\d+`)

func G3PRDProblems(content string, knowledge map[string]string, materials map[string]bool) []string {
	problems := PRDApprovalProblems(content)
	referenced := map[string]bool{}
	for _, match := range prdAssetIDPattern.FindAllString(content, -1) {
		id := strings.ToUpper(strings.TrimSpace(match))
		if id == "" || strings.HasPrefix(id, "REQ-") {
			continue
		}
		referenced[id] = true
	}

	unknown := []string{}
	for id := range referenced {
		if _, ok := knowledge[id]; ok {
			continue
		}
		if materials[id] {
			continue
		}
		unknown = append(unknown, id)
	}
	sort.Strings(unknown)
	for _, id := range unknown {
		problems = append(problems, "PRD 确认预检：PRD 引用了不存在的资产 "+id)
	}

	uncovered := []string{}
	for id, status := range knowledge {
		if !strings.HasPrefix(id, "BR-") {
			continue
		}
		if strings.TrimSpace(status) != "已确认" {
			continue
		}
		if !referenced[id] {
			uncovered = append(uncovered, id)
		}
	}
	sort.Strings(uncovered)
	for _, id := range uncovered {
		problems = append(problems, "PRD 确认预检：已确认规则 "+id+" 未被 PRD 覆盖")
	}
	return problems
}
