package requirementmgmt

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// MULT-99 requirement analysis session decisions and G2 precheck.
//
// The analysis session keeps its scope/exclusions and OQ/knowledge
// dispositions in ordinary requirement comments with a structured marker:
//
//	<!-- analysis:decision requirement=REQ-xxx -->
//	- 范围：...
//	- 排除项：...
//	- OQ-001：关闭｜责任人：张三｜说明：...
//
// No table or store is added: the requirement issue timeline is the state.

var (
	analysisDecisionMarker = regexp.MustCompile(`<!--\s*analysis:decision\s+([^>]*?)\s*-->`)
	analysisDecisionLine   = regexp.MustCompile(`^[-*+]\s*([^：:]+)[：:]\s*(.*)$`)
	analysisEntryID        = regexp.MustCompile(`^[A-Za-z]+-\d+$`)
)

type AnalysisDisposition struct {
	ID       string
	Decision string
	Owner    string
	Note     string
}

type AnalysisDecision struct {
	Scope              []string
	Exclusions         []string
	ScopeRecorded      bool
	ExclusionsRecorded bool
	Dispositions       map[string]AnalysisDisposition
}

type scopeSections struct {
	scope              []string
	exclusions         []string
	scopeRecorded      bool
	exclusionsRecorded bool
}

func appendUniqueText(values []string, value string) []string {
	value = strings.TrimSpace(value)
	if value == "" || value == "无" {
		return values
	}
	for _, existing := range values {
		if existing == value {
			return values
		}
	}
	return append(values, value)
}

func splitScopeList(value string) []string {
	parts := strings.FieldsFunc(value, func(r rune) bool {
		return r == '、' || r == ',' || r == '，' || r == ';' || r == '；'
	})
	out := []string{}
	for _, part := range parts {
		out = appendUniqueText(out, part)
	}
	return out
}

func parseScopeFromDescription(description string) scopeSections {
	result := scopeSections{}
	text := strings.ReplaceAll(description, "\r\n", "\n")
	section := ""
	pushScope := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" {
			return
		}
		result.scopeRecorded = true
		result.scope = appendUniqueText(result.scope, value)
	}
	pushExclusion := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" {
			return
		}
		result.exclusionsRecorded = true
		result.exclusions = appendUniqueText(result.exclusions, value)
	}
	applyKeyValue := func(key, value string) bool {
		switch key {
		case "范围":
			result.scopeRecorded = true
			for _, item := range splitScopeList(value) {
				pushScope(item)
			}
			return true
		case "排除项", "排除":
			result.exclusionsRecorded = true
			for _, item := range splitScopeList(value) {
				pushExclusion(item)
			}
			return true
		}
		return false
	}

	for _, rawLine := range strings.Split(text, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "# ") || strings.HasPrefix(line, "## ") {
			title := strings.TrimSpace(strings.TrimLeft(line, "#"))
			hasScope := strings.Contains(title, "范围")
			hasExclusion := strings.Contains(title, "排除") || strings.Contains(title, "不包含") || strings.Contains(title, "不在范围")
			switch {
			case hasScope && hasExclusion:
				section = "both"
			case hasExclusion:
				section = "exclusions"
			case hasScope:
				section = "scope"
			default:
				section = ""
			}
			continue
		}
		body := line
		bullet := false
		if match := bulletLine.FindStringSubmatch(line); match != nil {
			body = strings.TrimSpace(match[1])
			bullet = true
		}
		var key, value string
		hasKeyValue := false
		if idx := strings.IndexAny(body, "：:"); idx >= 0 {
			key = strings.TrimSpace(body[:idx])
			rest := body[idx:]
			_, size := utf8.DecodeRuneInString(rest)
			value = strings.TrimSpace(rest[size:])
			hasKeyValue = true
		}
		if section == "" {
			if bullet && hasKeyValue {
				applyKeyValue(key, value)
			}
			continue
		}
		if section == "both" {
			if hasKeyValue && applyKeyValue(key, value) {
				continue
			}
			pushScope(body)
			continue
		}
		if !bullet {
			continue
		}
		if section == "scope" {
			pushScope(body)
		} else {
			pushExclusion(body)
		}
	}
	return result
}

func trimDecisionPrefix(part, label string) (string, bool) {
	for _, prefix := range []string{label + "：", label + ":"} {
		if strings.HasPrefix(part, prefix) {
			return strings.TrimSpace(strings.TrimPrefix(part, prefix)), true
		}
	}
	return "", false
}

func parseDispositionValue(id, raw string) AnalysisDisposition {
	raw = strings.ReplaceAll(raw, "|", "｜")
	parts := strings.Split(raw, "｜")
	disposition := AnalysisDisposition{ID: strings.ToUpper(strings.TrimSpace(id))}
	if len(parts) > 0 {
		disposition.Decision = strings.TrimSpace(parts[0])
	}
	for _, part := range parts[1:] {
		part = strings.TrimSpace(part)
		if value, ok := trimDecisionPrefix(part, "责任人"); ok {
			disposition.Owner = value
		} else if value, ok := trimDecisionPrefix(part, "说明"); ok {
			disposition.Note = value
		}
	}
	return disposition
}

type parsedDecisionComment struct {
	scopeRecorded      bool
	scope              []string
	exclusionsRecorded bool
	exclusions         []string
	dispositions       []AnalysisDisposition
}

func parseDecisionComment(content string) parsedDecisionComment {
	parsed := parsedDecisionComment{}
	if !analysisDecisionMarker.MatchString(content) {
		return parsed
	}
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	for _, rawLine := range strings.Split(normalized, "\n") {
		line := strings.TrimSpace(rawLine)
		match := analysisDecisionLine.FindStringSubmatch(line)
		if match == nil {
			continue
		}
		key := strings.TrimSpace(match[1])
		value := strings.TrimSpace(match[2])
		switch {
		case key == "范围":
			parsed.scopeRecorded = true
			parsed.scope = splitScopeList(value)
		case key == "排除项" || key == "排除":
			parsed.exclusionsRecorded = true
			parsed.exclusions = splitScopeList(value)
		case analysisEntryID.MatchString(key):
			parsed.dispositions = append(parsed.dispositions, parseDispositionValue(key, value))
		}
	}
	return parsed
}

// ParseAnalysisDecision merges the scope/exclusions in the requirement body
// with the newest structured decision comments on the issue timeline.
func ParseAnalysisDecision(description string, comments []string) AnalysisDecision {
	base := parseScopeFromDescription(description)
	decision := AnalysisDecision{
		Scope:              base.scope,
		Exclusions:         base.exclusions,
		ScopeRecorded:      base.scopeRecorded,
		ExclusionsRecorded: base.exclusionsRecorded,
		Dispositions:       map[string]AnalysisDisposition{},
	}
	for _, content := range comments {
		parsed := parseDecisionComment(content)
		if parsed.scopeRecorded {
			decision.Scope = parsed.scope
			decision.ScopeRecorded = true
		}
		if parsed.exclusionsRecorded {
			decision.Exclusions = parsed.exclusions
			decision.ExclusionsRecorded = true
		}
		for _, disposition := range parsed.dispositions {
			decision.Dispositions[strings.ToUpper(disposition.ID)] = disposition
		}
	}
	return decision
}

func dispositionRecorded(decision AnalysisDecision, id string) bool {
	disposition, ok := decision.Dispositions[strings.ToUpper(strings.TrimSpace(id))]
	return ok && strings.TrimSpace(disposition.Decision) != ""
}

// G2RangeProblems is the G2 range precheck: source trace present, scope and
// exclusions explicit, and referenced pending knowledge / unresolved OQ have a
// recorded conclusion or explicit waiver. knowledge maps entry ID to status.
func G2RangeProblems(description string, comments []string, knowledge map[string]string) []string {
	trace := ParseSourceTrace(description)
	decision := ParseAnalysisDecision(description, comments)
	problems := []string{}
	if !trace.Present {
		problems = append(problems, "范围确认预检：需求正文缺少「## 来源追溯」")
	}
	if len(decision.Scope) == 0 {
		problems = append(problems, "范围确认预检：缺少范围说明")
	}
	if !decision.ExclusionsRecorded {
		problems = append(problems, "范围确认预检：缺少排除项说明")
	}
	for _, rawID := range trace.Knowledge {
		id := strings.TrimSpace(rawID)
		upper := strings.ToUpper(id)
		status, found := knowledge[upper]
		if !found {
			continue
		}
		if status == "已确认" || status == "已废弃" {
			continue
		}
		if dispositionRecorded(decision, id) {
			continue
		}
		if strings.HasPrefix(upper, "OQ-") {
			problems = append(problems, "范围确认预检："+id+" 尚未有处理结论或显式豁免")
			continue
		}
		problems = append(problems, "范围确认预检：待确认知识 "+id+" 尚未有结论或显式豁免")
	}
	return problems
}
