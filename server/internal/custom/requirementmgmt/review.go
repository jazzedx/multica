package requirementmgmt

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// MULT-103: pure helpers for upstream `docId@revision` metadata comparison.
// They mirror the docs workbench review model so the gate endpoint blocks
// G3–G5 on stale upstream evidence instead of relying on the UI alone.

type UpstreamRevisionRef struct {
	Label    string
	Kind     string
	DocID    string
	Revision int64
}

var upstreamRefPattern = regexp.MustCompile(`^(?:(.+?)\s+)?([A-Za-z0-9_-]+)@(\d+)$`)

func stageDocHeaderFieldValue(content, field string) string {
	pattern := regexp.MustCompile(`(?m)^\s*-\s*` + regexp.QuoteMeta(field) + `\s*[：:]\s*(.*)$`)
	match := pattern.FindStringSubmatch(strings.ReplaceAll(content, "\r\n", "\n"))
	if match == nil {
		return ""
	}
	return strings.TrimSpace(match[1])
}

func upstreamKindFromLabel(label string) string {
	upper := strings.ToUpper(strings.TrimSpace(label))
	switch {
	case upper == "":
		return ""
	case strings.Contains(upper, "PRD"):
		return "prd"
	case strings.Contains(upper, "UED"):
		return "ued"
	case strings.Contains(upper, "契约"):
		return "contract"
	case strings.Contains(upper, "4A") || strings.Contains(upper, "架构"):
		return "architecture"
	case strings.Contains(upper, "知识"):
		return "knowledge"
	}
	return ""
}

func artifactDisplayLabel(kind string) string {
	switch kind {
	case "prd":
		return "PRD"
	case "ued":
		return "UED"
	case "contract":
		return "契约与决策"
	case "architecture":
		return "4A 架构"
	case "knowledge":
		return "知识文档"
	default:
		return kind
	}
}

// ParseUpstreamRevisionRefs reads `Kind docId@revision` segments off the
// `- 上游 revision：` metadata header of a stage document.
func ParseUpstreamRevisionRefs(content string) []UpstreamRevisionRef {
	header := stageDocHeaderFieldValue(content, "上游 revision")
	if header == "" {
		return nil
	}
	parts := strings.FieldsFunc(header, func(r rune) bool {
		return r == '；' || r == ';' || r == '，' || r == ','
	})
	refs := make([]UpstreamRevisionRef, 0, len(parts))
	for _, raw := range parts {
		segment := strings.TrimSpace(raw)
		if segment == "" {
			continue
		}
		match := upstreamRefPattern.FindStringSubmatch(segment)
		if match == nil {
			continue
		}
		revision, err := strconv.ParseInt(match[3], 10, 64)
		if err != nil {
			continue
		}
		label := strings.TrimSpace(match[1])
		refs = append(refs, UpstreamRevisionRef{
			Label:    label,
			Kind:     upstreamKindFromLabel(label),
			DocID:    strings.TrimSpace(match[2]),
			Revision: revision,
		})
	}
	return refs
}

// UpstreamStaleProblems compares recorded upstream refs on one artifact doc
// with the current artifact doc ids/revisions (and knowledge doc revisions
// keyed by doc id). Messages contain 需复核（依据已变更） and are stable-ordered.
func UpstreamStaleProblems(
	docKind, content string,
	currentDocIDs map[string]string,
	currentRevisions map[string]int64,
) []string {
	artifactLabel := artifactDisplayLabel(docKind)
	refs := ParseUpstreamRevisionRefs(content)
	problems := make([]string, 0)
	seen := map[string]bool{}
	add := func(message string) {
		if message == "" || seen[message] {
			return
		}
		seen[message] = true
		problems = append(problems, message)
	}
	for _, ref := range refs {
		kind := ref.Kind
		if kind == "" {
			kinds := make([]string, 0, len(currentDocIDs))
			for candidate := range currentDocIDs {
				kinds = append(kinds, candidate)
			}
			sort.Strings(kinds)
			for _, candidate := range kinds {
				if currentDocIDs[candidate] == ref.DocID {
					kind = candidate
					break
				}
			}
			if kind == "" {
				if _, ok := currentRevisions[ref.DocID]; ok {
					kind = "knowledge"
				}
			}
		}
		if kind == "" {
			continue
		}
		if kind != "knowledge" {
			upstreamLabel := artifactDisplayLabel(kind)
			if currentID, ok := currentDocIDs[kind]; ok && currentID != "" && currentID != ref.DocID {
				add(fmt.Sprintf("%s 需复核（依据已变更）：上游 %s 文档已从 %s 变更为 %s",
					artifactLabel, upstreamLabel, ref.DocID, currentID))
				continue
			}
		}
		current, ok := currentRevisions[ref.DocID]
		if !ok || current == ref.Revision {
			continue
		}
		upstreamLabel := artifactDisplayLabel(kind)
		add(fmt.Sprintf("%s 需复核（依据已变更）：上游 %s %s revision %d→%d",
			artifactLabel, upstreamLabel, ref.DocID, ref.Revision, current))
	}
	return problems
}

// ParseStageDocKnowledgeSourceIDs reads the `- 来源知识条目：` header ids.
func ParseStageDocKnowledgeSourceIDs(content string) []string {
	header := stageDocHeaderFieldValue(content, "来源知识条目")
	if header == "" {
		return nil
	}
	seen := map[string]bool{}
	ids := make([]string, 0)
	for _, raw := range strings.FieldsFunc(header, func(r rune) bool {
		return r == '、' || r == ',' || r == '，' || r == ';' || r == '；'
	}) {
		id := strings.ToUpper(strings.TrimSpace(raw))
		if id == "" || id == "无" || seen[id] {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
	}
	return ids
}

func hasExplicitKnowledgeUpstreamRef(content string) bool {
	for _, ref := range ParseUpstreamRevisionRefs(content) {
		if ref.Kind == "knowledge" {
			return true
		}
	}
	return false
}

// KnowledgeRevisionStaleProblems flags a stage doc whose referenced knowledge
// entries were revised after the doc was produced. Once the doc records
// explicit knowledge doc revisions in its 上游 revision header, that header
// governs (so a re-reviewed doc unblocks the gate).
func KnowledgeRevisionStaleProblems(docKind, content string, revised map[string]string) []string {
	if len(revised) == 0 || hasExplicitKnowledgeUpstreamRef(content) {
		return nil
	}
	artifactLabel := artifactDisplayLabel(docKind)
	ids := ParseStageDocKnowledgeSourceIDs(content)
	problems := make([]string, 0)
	seen := map[string]bool{}
	for _, id := range ids {
		detail, ok := revised[id]
		if !ok || strings.TrimSpace(detail) == "" {
			continue
		}
		message := fmt.Sprintf("%s 需复核（依据已变更）：%s", artifactLabel, detail)
		if seen[message] {
			continue
		}
		seen[message] = true
		problems = append(problems, message)
	}
	return problems
}

func dedupeProblems(problems []string) []string {
	out := make([]string, 0, len(problems))
	seen := map[string]bool{}
	for _, problem := range problems {
		if problem == "" || seen[problem] {
			continue
		}
		seen[problem] = true
		out = append(out, problem)
	}
	return out
}
