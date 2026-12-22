package requirementmgmt

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// MULT-101 G4 UED precheck.
//
// The UED draft generated from the approved PRD must cover every PRD REQ and
// correspond to each REQ's fields/interaction rules item by item, cover the
// five key states (正常/空状态/加载中/异常/边界) or explicitly mark them 不适用
// with a reason, and still point at the current PRD doc/revision recorded in
// its metadata header. The precheck is deterministic and shared with the
// client g4Precheck so the generated draft, the review card and the human gate
// agree on what "ready for G4" means.

var (
	uedReqHeadingLevel  = regexp.MustCompile(`(?i)^(#{2,6})\s+((?:REQ|SPEC)-\d+)[\s:：\-—–.、|｜]*(.*)$`)
	uedFieldLine        = regexp.MustCompile(`^\s*[-*+]\s*字段(?:\s*规格)?\s*[：:]\s*(.*)$`)
	uedInteractionLine  = regexp.MustCompile(`^\s*[-*+]\s*(?:交互规则|交互)\s*[：:]\s*(.*)$`)
	uedLegacyRuleLabel  = regexp.MustCompile(`^\s*[-*+]\s*(?:业务规则与前置条件|业务规则|前置条件)\s*[：:]\s*(.*)$`)
	uedAcceptanceLabel  = regexp.MustCompile(`^\s*[-*+]\s*(?:业务验收标准|验收标准|验收|AC)\s*[：:]\s*(.*)$`)
	uedPriorityLabel    = regexp.MustCompile(`^\s*[-*+]\s*(?:优先级|关联规则|关联资产|规则引用|说明|描述|需求描述)\s*[：:]`)
	uedCoverageLabel    = regexp.MustCompile(`^\s*[-*+]\s*状态覆盖\s*[：:]`)
	uedStateLine        = regexp.MustCompile(`^\s*[-*+]\s*(正常状态|正常|空状态|空态|空|加载中|加载|异常状态|异常|边界状态|边界)\s*[：:]\s*(.*)$`)
	uedUpstreamHeader   = regexp.MustCompile(`(?m)^\s*-\s*上游 revision\s*[：:]\s*(.+)$`)
	uedUpstreamValue    = regexp.MustCompile(`(?i)^(?:PRD\s+)?(.+?)@(\d+)$`)
	uedStateLabelsOrder = []string{"正常", "空状态", "加载中", "异常", "边界"}
)

type parsedReqBlock struct {
	id    string
	level int
	lines []string
}

func splitReqBlocks(content string) []parsedReqBlock {
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	blocks := []parsedReqBlock{}
	var current *parsedReqBlock
	flush := func() {
		if current != nil {
			blocks = append(blocks, *current)
			current = nil
		}
	}
	for _, raw := range lines {
		trimmed := strings.TrimSpace(raw)
		if match := uedReqHeadingLevel.FindStringSubmatch(trimmed); match != nil {
			flush()
			current = &parsedReqBlock{id: strings.ToUpper(match[2]), level: len(match[1])}
			continue
		}
		if current == nil {
			continue
		}
		if heading := anyHeading.FindStringSubmatch(trimmed); heading != nil && len(heading[1]) <= current.level {
			flush()
			continue
		}
		current.lines = append(current.lines, raw)
	}
	flush()
	return blocks
}

func goFieldName(raw string) string {
	value := cleanText(raw)
	if value == "" {
		return ""
	}
	for _, separator := range []string{"|", "｜", "（", "("} {
		if idx := strings.Index(value, separator); idx >= 0 {
			value = strings.TrimSpace(value[:idx])
		}
	}
	return strings.TrimSpace(value)
}

type prdReqShape struct {
	id           string
	fields       []string
	interactions []string
}

func parsePrdReqShapes(content string) []prdReqShape {
	shapes := []prdReqShape{}
	for _, block := range splitReqBlocks(content) {
		shape := prdReqShape{id: block.id}
		section := ""
		for _, raw := range block.lines {
			trimmed := strings.TrimSpace(raw)
			if trimmed == "" {
				continue
			}
			if heading := anyHeading.FindStringSubmatch(trimmed); heading != nil {
				text := cleanText(heading[2])
				switch {
				case strings.Contains(text, "字段"):
					section = "fields"
				case strings.Contains(text, "交互"):
					section = "interactions"
				default:
					section = ""
				}
				continue
			}
			if match := uedFieldLine.FindStringSubmatch(raw); match != nil {
				rest := cleanText(match[1])
				if rest != "" {
					if name := goFieldName(rest); name != "" {
						shape.fields = append(shape.fields, name)
					}
				}
				section = "fields"
				continue
			}
			if match := uedInteractionLine.FindStringSubmatch(raw); match != nil {
				if value := cleanText(match[1]); value != "" {
					shape.interactions = append(shape.interactions, value)
				}
				section = "interactions"
				continue
			}
			if match := uedLegacyRuleLabel.FindStringSubmatch(raw); match != nil {
				if value := cleanText(match[1]); value != "" {
					shape.interactions = append(shape.interactions, value)
				}
				section = "interactions"
				continue
			}
			if uedAcceptanceLabel.MatchString(raw) {
				section = "acceptance"
				continue
			}
			if uedPriorityLabel.MatchString(raw) {
				section = ""
				continue
			}
			bullet := bulletLine.FindStringSubmatch(trimmed)
			if bullet == nil {
				continue
			}
			value := cleanText(bullet[1])
			if value == "" {
				continue
			}
			if section == "fields" {
				if name := goFieldName(value); name != "" && name != "待补充" {
					shape.fields = append(shape.fields, name)
				}
			} else if section == "interactions" {
				shape.interactions = append(shape.interactions, value)
			}
		}
		shapes = append(shapes, shape)
	}
	return shapes
}

type uedReqShape struct {
	id           string
	fields       []string
	rawFieldLine int
	interactions []string
	states       map[string]string
}

func canonicalUedStateLabel(label string) string {
	text := strings.TrimSpace(label)
	switch {
	case strings.HasPrefix(text, "正常"):
		return "正常"
	case strings.HasPrefix(text, "空"):
		return "空状态"
	case strings.HasPrefix(text, "加载"):
		return "加载中"
	case strings.HasPrefix(text, "异常") || strings.HasPrefix(text, "错误"):
		return "异常"
	case strings.HasPrefix(text, "边界"):
		return "边界"
	}
	return ""
}

func parseUedReqShapes(content string) []uedReqShape {
	shapes := []uedReqShape{}
	for _, block := range splitReqBlocks(content) {
		shape := uedReqShape{id: block.id, states: map[string]string{}}
		section := ""
		for _, raw := range block.lines {
			trimmed := strings.TrimSpace(raw)
			if trimmed == "" {
				continue
			}
			if heading := anyHeading.FindStringSubmatch(trimmed); heading != nil {
				text := cleanText(heading[2])
				switch {
				case strings.Contains(text, "字段"):
					section = "fields"
				case strings.Contains(text, "交互"):
					section = "interactions"
				default:
					section = ""
				}
				continue
			}
			if match := uedStateLine.FindStringSubmatch(raw); match != nil {
				label := canonicalUedStateLabel(match[1])
				if label != "" {
					shape.states[label] = strings.TrimSpace(match[2])
				}
				section = ""
				continue
			}
			if match := uedFieldLine.FindStringSubmatch(raw); match != nil {
				shape.rawFieldLine++
				rest := cleanText(match[1])
				if rest != "" {
					if name := goFieldName(rest); name != "" && name != "待补充" {
						shape.fields = append(shape.fields, name)
					}
				}
				section = "fields"
				continue
			}
			if match := uedInteractionLine.FindStringSubmatch(raw); match != nil {
				if value := cleanText(match[1]); value != "" {
					shape.interactions = append(shape.interactions, value)
				}
				section = "interactions"
				continue
			}
			if uedAcceptanceLabel.MatchString(raw) || uedPriorityLabel.MatchString(raw) || uedCoverageLabel.MatchString(raw) {
				section = ""
				continue
			}
			bullet := bulletLine.FindStringSubmatch(trimmed)
			if bullet == nil {
				continue
			}
			value := cleanText(bullet[1])
			if value == "" {
				continue
			}
			if section == "fields" {
				shape.rawFieldLine++
				if name := goFieldName(value); name != "" && name != "待补充" {
					shape.fields = append(shape.fields, name)
				}
			} else if section == "interactions" {
				shape.interactions = append(shape.interactions, value)
			}
		}
		shapes = append(shapes, shape)
	}
	return shapes
}

func containsCorrespondingText(want string, candidates []string) bool {
	wanted := cleanText(want)
	if wanted == "" {
		return true
	}
	for _, candidate := range candidates {
		value := cleanText(candidate)
		if value == "" {
			continue
		}
		if value == wanted || strings.Contains(value, wanted) || strings.Contains(wanted, value) {
			return true
		}
	}
	return false
}

func uedStateStatus(raw string) (status string, reasonMissing bool) {
	value := strings.TrimSpace(raw)
	if value == "" || strings.Contains(value, "待补充") {
		return "pending", false
	}
	rest := ""
	switch {
	case strings.HasPrefix(value, "不适用"):
		rest = strings.TrimPrefix(value, "不适用")
	case strings.HasPrefix(strings.ToUpper(value), "N/A"):
		rest = value[3:]
	case strings.EqualFold(value, "NA") || strings.HasPrefix(strings.ToUpper(value), "NA：") || strings.HasPrefix(strings.ToUpper(value), "NA:"):
		rest = value[2:]
	default:
		return "covered", false
	}
	reason := strings.TrimSpace(rest)
	reason = strings.TrimLeft(reason, " \t：:（()-—–")
	reason = strings.TrimRight(reason, " \t）)")
	if strings.TrimSpace(reason) == "" {
		return "pending", true
	}
	return "na", false
}

func parseUedUpstream(content string) (string, int64, bool) {
	match := uedUpstreamHeader.FindStringSubmatch(content)
	if match == nil {
		return "", 0, false
	}
	value := strings.TrimSpace(match[1])
	parts := uedUpstreamValue.FindStringSubmatch(value)
	if parts == nil {
		return "", 0, false
	}
	revision, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil {
		return "", 0, false
	}
	return strings.TrimSpace(parts[1]), revision, true
}

// G4UEDProblems validates the G4 UED gate against the current PRD document:
// UED covers all PRD REQ blocks, fields and interaction rules correspond item
// by item, key states are covered or explicitly marked 不适用 with a reason,
// and the recorded upstream PRD docId@revision matches the current PRD.
func G4UEDProblems(uedContent, prdContent, prdDocID string, prdRevision int64) []string {
	problems := []string{}
	prdShapes := parsePrdReqShapes(prdContent)
	uedShapes := parseUedReqShapes(uedContent)
	uedByID := map[string]uedReqShape{}
	for _, shape := range uedShapes {
		uedByID[strings.ToUpper(shape.id)] = shape
	}
	prdIDs := map[string]bool{}
	if len(prdShapes) == 0 {
		problems = append(problems, "设计确认预检：PRD 还没有 REQ 规则条目")
	}
	for _, prd := range prdShapes {
		id := strings.ToUpper(prd.id)
		prdIDs[id] = true
		ued, ok := uedByID[id]
		if !ok {
			problems = append(problems, fmt.Sprintf("设计确认预检：UED 缺少 %s 区块", id))
			continue
		}
		if len(prd.fields) > 0 {
			for _, field := range prd.fields {
				if !containsCorrespondingText(field, ued.fields) {
					problems = append(problems, fmt.Sprintf("设计确认预检：%s 缺少字段规格「%s」", id, field))
				}
			}
		} else if len(ued.fields) == 0 {
			problems = append(problems, fmt.Sprintf("设计确认预检：%s 缺少字段/控件规格", id))
		}
		for _, interaction := range prd.interactions {
			if !containsCorrespondingText(interaction, ued.interactions) {
				problems = append(problems, fmt.Sprintf("设计确认预检：%s 缺少交互规则「%s」", id, interaction))
			}
		}
		for _, label := range uedStateLabelsOrder {
			raw, exists := ued.states[label]
			if !exists {
				problems = append(problems, fmt.Sprintf("设计确认预检：%s 缺少状态「%s」", id, label))
				continue
			}
			status, reasonMissing := uedStateStatus(raw)
			if status != "pending" {
				continue
			}
			if reasonMissing {
				problems = append(problems, fmt.Sprintf("设计确认预检：%s 状态「%s」标注不适用但缺少理由", id, label))
			} else {
				problems = append(problems, fmt.Sprintf("设计确认预检：%s 状态「%s」待补充", id, label))
			}
		}
	}
	for _, ued := range uedShapes {
		id := strings.ToUpper(ued.id)
		if !prdIDs[id] {
			problems = append(problems, fmt.Sprintf("设计确认预检：UED 包含 PRD 未定义的 %s 区块", id))
		}
	}

	recordedDocID, recordedRevision, ok := parseUedUpstream(uedContent)
	if !ok {
		problems = append(problems, "设计确认预检：UED 缺少上游 PRD revision 记录")
	} else if strings.TrimSpace(prdDocID) != "" && recordedDocID != strings.TrimSpace(prdDocID) {
		problems = append(problems, "设计确认预检：上游 PRD 文档已变更，请基于当前 PRD 重新生成 UED")
	} else if recordedRevision != prdRevision {
		problems = append(problems, fmt.Sprintf("设计确认预检：上游 PRD 已变更（UED 依据 revision %d，PRD 当前 revision %d），请重新生成或对比差异", recordedRevision, prdRevision))
	}
	return problems
}
