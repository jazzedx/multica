package requirementmgmt

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// MULT-149 P2: parseable Given-When-Then acceptance entries, L2 task card
// traceability (L1 GWT refs + contract version) reverse lookup and the
// pre-G8 uncovered GWT list.

type GWTEntry struct {
	ID    string `json:"id"`
	ReqID string `json:"reqId"`
	Given string `json:"given"`
	When  string `json:"when"`
	Then  string `json:"then"`
}

type TaskCardTrace struct {
	IssueID         string   `json:"issueId"`
	Title           string   `json:"title"`
	Level           string   `json:"level"`
	GWTRefs         []string `json:"gwtRefs"`
	ContractVersion string   `json:"contractVersion"`
}

type TaskTraceInput struct {
	Tasks           []TaskCardTrace
	Entries         []GWTEntry
	ContractVersion string
}

var (
	gwtHeading    = regexp.MustCompile(`(?i)^\s*#{2,6}\s+(GWT-\d+)\b`)
	gwtInline     = regexp.MustCompile(`(?i)^\s*[-*+]\s*(GWT-\d+)\s*[：:]\s*(.+)$`)
	gwtPartLabel  = regexp.MustCompile(`(?i)^\s*[-*+]\s*(?:Given|When|Then)\s*[：:]\s*(.+)$`)
	gwtInlinePart = regexp.MustCompile(`(?i)Given\s*[：:]?\s*(.*?)\s*When\s*[：:]?\s*(.*?)\s*Then\s*[：:]?\s*(.*)$`)
	gwtHeadLine   = regexp.MustCompile(`(?i)(GWT-\d+)\s*[：:]?\s*(.*)$`)
	taskGWTPrefix = regexp.MustCompile(`(?i)^\s*[-*+]?\s*(?:承接\s*)?GWT(?:\s*(?:条目|引用))?\s*[：:]\s*(.+)$`)
	taskContract  = regexp.MustCompile(`(?i)^\s*[-*+]?\s*契约版本\s*[：:]\s*(\S+)`)
	gwtRefPattern = regexp.MustCompile(`(?i)GWT-\d+`)
)

// ParseGWTEntries extracts Given-When-Then entries from PRD content. Both
// block form (`### GWT-001` with `- Given：`/`- When：`/`- Then：` bullets) and
// inline form (`- GWT-001：Given … When … Then …`) are supported.
func ParseGWTEntries(content string) []GWTEntry {
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	entries := []GWTEntry{}
	seen := map[string]bool{}
	reqID := ""
	current := (*GWTEntry)(nil)
	flush := func() {
		if current == nil {
			return
		}
		if current.Given != "" || current.When != "" || current.Then != "" {
			if !seen[current.ID] {
				seen[current.ID] = true
				entries = append(entries, *current)
			}
		}
		current = nil
	}
	for _, raw := range strings.Split(normalized, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if m := reqHeading.FindStringSubmatch(line); m != nil {
			reqID = strings.ToUpper(strings.TrimSpace(m[2]))
		}
		if m := gwtHeading.FindStringSubmatch(line); m != nil {
			flush()
			id := strings.ToUpper(strings.TrimSpace(m[1]))
			if seen[id] {
				current = nil
				continue
			}
			current = &GWTEntry{ID: id, ReqID: reqID}
			rest := strings.TrimSpace(gwtHeadLine.FindStringSubmatch(line)[2])
			if parsed, ok := parseInlineGWT(rest); ok {
				current.Given, current.When, current.Then = parsed[0], parsed[1], parsed[2]
				flush()
			}
			continue
		}
		if m := gwtInline.FindStringSubmatch(line); m != nil {
			flush()
			id := strings.ToUpper(strings.TrimSpace(m[1]))
			if seen[id] {
				continue
			}
			if parsed, ok := parseInlineGWT(m[2]); ok {
				seen[id] = true
				entries = append(entries, GWTEntry{ID: id, ReqID: reqID, Given: parsed[0], When: parsed[1], Then: parsed[2]})
			}
			continue
		}
		if current != nil {
			if m := gwtPartLabel.FindStringSubmatch(line); m != nil {
				lower := strings.ToLower(line)
				value := strings.TrimSpace(m[1])
				switch {
				case strings.Contains(lower, "given"):
					current.Given = value
				case strings.Contains(lower, "when"):
					current.When = value
				case strings.Contains(lower, "then"):
					current.Then = value
				}
			}
		}
	}
	flush()
	return entries
}

func parseInlineGWT(text string) ([]string, bool) {
	m := gwtInlinePart.FindStringSubmatch(strings.TrimSpace(text))
	if m == nil {
		return nil, false
	}
	return []string{strings.TrimSpace(m[1]), strings.TrimSpace(m[2]), strings.TrimSpace(m[3])}, true
}

// TaskTraceProblems validates that every L2 task card references its L1 GWT
// entries and the current contract version.
func TaskTraceProblems(input TaskTraceInput) []string {
	problems := []string{}
	entryIDs := map[string]bool{}
	for _, entry := range input.Entries {
		entryIDs[strings.ToUpper(entry.ID)] = true
	}
	for _, task := range input.Tasks {
		if task.Level != "" && task.Level != LevelTask {
			continue
		}
		title := strings.TrimSpace(task.Title)
		if title == "" {
			title = task.IssueID
		}
		if len(task.GWTRefs) == 0 {
			problems = append(problems, fmt.Sprintf("L2 任务卡「%s」缺少承接的 L1 GWT 条目引用", title))
		}
		for _, ref := range task.GWTRefs {
			id := strings.ToUpper(strings.TrimSpace(ref))
			if id == "" || !entryIDs[id] {
				problems = append(problems, fmt.Sprintf("L2 任务卡「%s」引用了不存在的 GWT 条目 %s", title, strings.TrimSpace(ref)))
			}
		}
		version := strings.TrimSpace(task.ContractVersion)
		if version == "" {
			problems = append(problems, fmt.Sprintf("L2 任务卡「%s」缺少契约版本引用", title))
		} else if current := strings.TrimSpace(input.ContractVersion); current != "" && version != current {
			problems = append(problems, fmt.Sprintf("L2 任务卡「%s」引用的契约版本 %s 与当前契约版本 %s 不一致", title, version, current))
		}
	}
	return problems
}

// UncoveredGWTList returns the GWT entry IDs not referenced by any L2 task
// card, in document order.
func UncoveredGWTList(entries []GWTEntry, tasks []TaskCardTrace) []string {
	covered := map[string]bool{}
	for _, task := range tasks {
		if task.Level != "" && task.Level != LevelTask {
			continue
		}
		for _, ref := range task.GWTRefs {
			covered[strings.ToUpper(strings.TrimSpace(ref))] = true
		}
	}
	uncovered := []string{}
	seen := map[string]bool{}
	for _, entry := range entries {
		id := strings.ToUpper(strings.TrimSpace(entry.ID))
		if id == "" || covered[id] || seen[id] {
			continue
		}
		seen[id] = true
		uncovered = append(uncovered, entry.ID)
	}
	return uncovered
}

// G8UncoveredGWTProblems is the pre-G8 AI check listing uncovered GWTs.
func G8UncoveredGWTProblems(entries []GWTEntry, tasks []TaskCardTrace) []string {
	uncovered := UncoveredGWTList(entries, tasks)
	sort.Strings(uncovered)
	problems := make([]string, 0, len(uncovered))
	for _, id := range uncovered {
		problems = append(problems, "未覆盖 GWT 条目："+id)
	}
	return problems
}

// ParseTaskCardTrace reads an L2 task card's GWT references and contract
// version from its description lines (`GWT 条目：GWT-001、GWT-002`,
// `契约版本：contract@1`).
func ParseTaskCardTrace(issueID, title, description string) TaskCardTrace {
	trace := TaskCardTrace{IssueID: issueID, Title: title, Level: LevelTask, GWTRefs: []string{}, ContractVersion: ""}
	for _, raw := range strings.Split(strings.ReplaceAll(description, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if match := taskGWTPrefix.FindStringSubmatch(line); match != nil {
			for _, ref := range gwtRefPattern.FindAllString(match[1], -1) {
				id := strings.ToUpper(strings.TrimSpace(ref))
				if id != "" && !containsString(trace.GWTRefs, id) {
					trace.GWTRefs = append(trace.GWTRefs, id)
				}
			}
			continue
		}
		if match := taskContract.FindStringSubmatch(line); match != nil {
			trace.ContractVersion = strings.TrimSpace(match[1])
		}
	}
	return trace
}

// ContractVersionFromPRD reads the current contract version declared in a PRD
// or lightweight merged design doc (`契约版本：contract@1`).
func ContractVersionFromPRD(content string) string {
	for _, raw := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n") {
		if match := taskContract.FindStringSubmatch(strings.TrimSpace(raw)); match != nil {
			return strings.TrimSpace(match[1])
		}
	}
	return ""
}

// GWTsForTask resolves the L1 acceptance entries a task card references.
func GWTsForTask(task TaskCardTrace, entries []GWTEntry) []GWTEntry {
	byID := map[string]GWTEntry{}
	for _, entry := range entries {
		byID[strings.ToUpper(entry.ID)] = entry
	}
	resolved := []GWTEntry{}
	for _, ref := range task.GWTRefs {
		if entry, ok := byID[strings.ToUpper(strings.TrimSpace(ref))]; ok {
			resolved = append(resolved, entry)
		}
	}
	return resolved
}
