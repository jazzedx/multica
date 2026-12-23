package requirementmgmt

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// MULT-102 G5 contract precheck.
//
// It mirrors the client g5Precheck: PRD/UED/contract revisions are traceable;
// the contract covers every PRD REQ, UED field and key interaction; the data
// model fields correspond to PRD/UED fields with matching validation
// constraints; pending items block the gate; and when the architecture
// changes the 4A architecture doc records the current PRD/UED revisions.
// Unresolved OQ / unconfirmed knowledge are listed unless explicitly
// dispositioned in the analysis decision comment.

type G5ContractInput struct {
	PRDContent          string
	UEDContent          string
	ContractContent     string
	ArchitectureContent string
	PRDDocID            string
	PRDRevision         int64
	UEDDocID            string
	UEDRevision         int64
	ArchitectureChanged bool
}

var (
	contractCoveredFieldsLine = regexp.MustCompile(`^\s*[-*+]\s*覆盖\s+UED\s*字段\s*[：:]\s*(.*)$`)
	contractCoveredInterLine  = regexp.MustCompile(`^\s*[-*+]\s*覆盖\s+UED\s*交互\s*[：:]\s*(.*)$`)
	contractDataModelLine     = regexp.MustCompile(`^\s*[-*+]\s*数据模型\s*[：:]\s*(.*)$`)
	contractPendingLine       = regexp.MustCompile(`^\s*[-*+]\s*待确认项\s*[：:]\s*(.*)$`)
	contractFieldRowLine      = regexp.MustCompile(`^\s*[-*+]\s*字段\s*[：:]\s*(.*)$`)
	contractIndentedBullet    = regexp.MustCompile(`^\s+[-*+]\s+(.+)$`)
	contractTopBullet         = regexp.MustCompile(`^[-*+]\s+(.+)$`)
	contractLabelLine         = regexp.MustCompile(`^[-*+]\s+([^：:]+)[：:]\s*(.*)$`)
	contractUpstreamLine      = regexp.MustCompile(`(?m)^\s*-\s*上游 revision\s*[：:]\s*(.+)$`)
	contractUpstreamPRD       = regexp.MustCompile(`(?i)PRD\s+([^\s@；;]+)@(\d+)`)
	contractUpstreamUED       = regexp.MustCompile(`(?i)UED\s+([^\s@；;]+)@(\d+)`)
	contractReqHeading        = regexp.MustCompile(`^#{2,6}\s+((?:REQ|SPEC)-\d+)\s*(.*)$`)
)

type contractFieldRow struct {
	name       string
	control    string
	validation string
	raw        string
}

type contractBlockShape struct {
	id                  string
	coveredFields       []string
	coveredInteractions []string
	dataFields          []contractFieldRow
	pendingItems        []string
}

type prdFieldSpec struct {
	name       string
	validation string
}

func splitContractList(value string) []string {
	parts := strings.FieldsFunc(value, func(r rune) bool {
		return r == '、' || r == ',' || r == '，' || r == ';' || r == '；'
	})
	out := []string{}
	for _, part := range parts {
		trimmed := cleanText(part)
		if trimmed == "" || trimmed == "无" || trimmed == "-" || trimmed == "—" {
			continue
		}
		if !containsString(out, trimmed) {
			out = append(out, trimmed)
		}
	}
	return out
}

func appendUniqueString(values []string, value string) []string {
	if value == "" || containsString(values, value) {
		return values
	}
	return append(values, value)
}

func parseContractFieldRow(raw string) (contractFieldRow, bool) {
	parts := strings.Split(strings.ReplaceAll(raw, "｜", "|"), "|")
	row := contractFieldRow{raw: strings.TrimSpace(raw)}
	if len(parts) > 0 {
		row.name = cleanText(parts[0])
	}
	if len(parts) > 1 {
		row.control = cleanText(parts[1])
	}
	if len(parts) > 2 {
		row.validation = cleanText(parts[2])
	}
	if row.name == "" || row.name == "待确认" {
		return row, false
	}
	return row, true
}

func parseContractBlocks(content string) []contractBlockShape {
	blocks := []contractBlockShape{}
	for _, block := range splitReqBlocks(content) {
		shape := contractBlockShape{id: strings.ToUpper(strings.TrimSpace(block.id))}
		mode := ""
		for _, raw := range block.lines {
			trimmed := strings.TrimSpace(raw)
			if trimmed == "" {
				continue
			}
			if strings.HasPrefix(trimmed, "#") {
				mode = ""
				continue
			}
			if match := contractIndentedBullet.FindStringSubmatch(raw); match != nil {
				item := cleanText(match[1])
				if item == "" || strings.HasPrefix(item, "<!--") {
					continue
				}
				switch mode {
				case "interactions":
					if item != "无" {
						shape.coveredInteractions = appendUniqueString(shape.coveredInteractions, item)
					}
				case "pending":
					shape.pendingItems = appendUniqueString(shape.pendingItems, item)
				case "data":
					if fieldMatch := regexp.MustCompile(`^字段\s*[：:]\s*(.+)$`).FindStringSubmatch(item); fieldMatch != nil {
						row, ok := parseContractFieldRow(fieldMatch[1])
						if !ok {
							shape.pendingItems = appendUniqueString(shape.pendingItems, "数据模型字段待补充")
						} else {
							shape.dataFields = append(shape.dataFields, row)
						}
					}
				}
				continue
			}
			if match := contractCoveredFieldsLine.FindStringSubmatch(raw); match != nil {
				shape.coveredFields = splitContractList(match[1])
				mode = "fields"
				continue
			}
			if match := contractCoveredInterLine.FindStringSubmatch(raw); match != nil {
				value := cleanText(match[1])
				if value != "" && value != "无" {
					shape.coveredInteractions = appendUniqueString(shape.coveredInteractions, value)
				}
				mode = "interactions"
				continue
			}
			if contractDataModelLine.MatchString(raw) {
				mode = "data"
				continue
			}
			if match := contractPendingLine.FindStringSubmatch(raw); match != nil {
				value := cleanText(match[1])
				if value != "" && value != "无" {
					for _, item := range splitContractList(value) {
						shape.pendingItems = appendUniqueString(shape.pendingItems, item)
					}
				}
				mode = "pending"
				continue
			}
			if mode == "data" {
				if match := contractFieldRowLine.FindStringSubmatch(raw); match != nil {
					row, ok := parseContractFieldRow(match[1])
					if !ok {
						shape.pendingItems = appendUniqueString(shape.pendingItems, "数据模型字段待补充")
					} else {
						shape.dataFields = append(shape.dataFields, row)
					}
					continue
				}
			}
			if contractTopBullet.MatchString(trimmed) {
				if match := contractLabelLine.FindStringSubmatch(trimmed); match != nil {
					key := cleanText(match[1])
					if key == "补充" {
						mode = ""
						continue
					}
					mode = ""
				}
			}
		}
		blocks = append(blocks, shape)
	}
	return blocks
}

func parsePrdFieldSpecs(content string) map[string][]prdFieldSpec {
	result := map[string][]prdFieldSpec{}
	for _, block := range splitReqBlocks(content) {
		id := strings.ToUpper(strings.TrimSpace(block.id))
		specs := []prdFieldSpec{}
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
				case strings.Contains(text, "验收"):
					section = "acceptance"
				default:
					section = ""
				}
				continue
			}
			if match := uedFieldLine.FindStringSubmatch(raw); match != nil {
				section = "fields"
				rest := cleanText(match[1])
				if rest != "" {
					if parts := strings.Split(strings.ReplaceAll(rest, "｜", "|"), "|"); len(parts) >= 1 {
						name := cleanText(parts[0])
						validation := ""
						if len(parts) > 2 {
							validation = cleanText(parts[2])
						}
						if name != "" {
							specs = append(specs, prdFieldSpec{name: name, validation: validation})
						}
					}
				}
				continue
			}
			if uedInteractionLine.MatchString(raw) || uedLegacyRuleLabel.MatchString(raw) {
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
			if section != "fields" {
				continue
			}
			bullet := contractTopBullet.FindStringSubmatch(trimmed)
			if bullet == nil {
				continue
			}
			value := cleanText(bullet[1])
			if value == "" || value == "待确认" {
				continue
			}
			parts := strings.Split(strings.ReplaceAll(value, "｜", "|"), "|")
			name := cleanText(parts[0])
			if name == "" || name == "待确认" {
				continue
			}
			validation := ""
			if len(parts) > 2 {
				validation = cleanText(parts[2])
			}
			specs = append(specs, prdFieldSpec{name: name, validation: validation})
		}
		result[id] = specs
	}
	return result
}

func findContractFieldRow(rows []contractFieldRow, field string) (contractFieldRow, bool) {
	for _, row := range rows {
		if containsCorrespondingText(field, []string{row.name}) {
			return row, true
		}
	}
	return contractFieldRow{}, false
}

// G5ContractProblems validates the G5 contract gate against the current
// PRD/UED documents and (when provided) the updated 4A architecture doc.
func G5ContractProblems(input G5ContractInput) []string {
	problems := []string{}
	prdShapes := parsePrdReqShapes(input.PRDContent)
	prdFields := parsePrdFieldSpecs(input.PRDContent)
	uedShapes := parseUedReqShapes(input.UEDContent)
	uedByID := map[string]uedReqShape{}
	for _, shape := range uedShapes {
		uedByID[strings.ToUpper(shape.id)] = shape
	}
	contractBlocks := parseContractBlocks(input.ContractContent)
	contractByID := map[string]contractBlockShape{}
	for _, block := range contractBlocks {
		contractByID[block.id] = block
	}
	prdByID := map[string]prdReqShape{}
	for _, shape := range prdShapes {
		prdByID[strings.ToUpper(shape.id)] = shape
	}

	// UED upstream PRD revision consistency.
	if strings.TrimSpace(input.PRDDocID) != "" && strings.TrimSpace(input.UEDDocID) != "" && strings.TrimSpace(input.UEDContent) != "" {
		recordedDoc, recordedRevision, ok := parseUedUpstream(input.UEDContent)
		if !ok {
			problems = append(problems, "契约确认预检：UED 缺少上游 PRD revision 记录")
		} else if recordedDoc != strings.TrimSpace(input.PRDDocID) {
			problems = append(problems, "契约确认预检：上游 PRD 文档已变更，请基于当前 PRD 重新生成或复核 UED")
		} else if recordedRevision != input.PRDRevision {
			problems = append(problems, fmt.Sprintf("契约确认预检：上游 PRD 已变更（UED 依据 revision %d，PRD 当前 revision %d），请重新生成或复核 UED", recordedRevision, input.PRDRevision))
		}
	}

	// Contract upstream PRD/UED revision consistency.
	if strings.TrimSpace(input.ContractContent) != "" {
		headerMatch := contractUpstreamLine.FindStringSubmatch(input.ContractContent)
		if headerMatch == nil {
			problems = append(problems, "契约确认预检：契约缺少上游 PRD/UED revision 记录")
		} else {
			header := strings.TrimSpace(headerMatch[1])
			prdMatch := contractUpstreamPRD.FindStringSubmatch(header)
			uedMatch := contractUpstreamUED.FindStringSubmatch(header)
			if prdMatch == nil || uedMatch == nil {
				problems = append(problems, "契约确认预检：契约缺少上游 PRD/UED revision 记录")
			} else {
				recordedPrdDoc := strings.TrimSpace(prdMatch[1])
				recordedUedDoc := strings.TrimSpace(uedMatch[1])
				recordedPrdRev, prdErr := strconv.ParseInt(prdMatch[2], 10, 64)
				recordedUedRev, uedErr := strconv.ParseInt(uedMatch[2], 10, 64)
				if prdErr != nil || uedErr != nil {
					problems = append(problems, "契约确认预检：契约缺少上游 PRD/UED revision 记录")
				} else {
					prdDocChanged := strings.TrimSpace(input.PRDDocID) != "" && recordedPrdDoc != strings.TrimSpace(input.PRDDocID)
					uedDocChanged := strings.TrimSpace(input.UEDDocID) != "" && recordedUedDoc != strings.TrimSpace(input.UEDDocID)
					prdRevChanged := strings.TrimSpace(input.PRDDocID) != "" && recordedPrdRev != input.PRDRevision
					uedRevChanged := strings.TrimSpace(input.UEDDocID) != "" && recordedUedRev != input.UEDRevision
					if prdDocChanged || uedDocChanged || prdRevChanged || uedRevChanged {
						problems = append(problems, fmt.Sprintf(
							"契约确认预检：上游 PRD/UED 已变更（契约依据 PRD revision %d、UED revision %d，当前 PRD revision %d、UED revision %d），请重新生成或复核契约",
							recordedPrdRev, recordedUedRev, input.PRDRevision, input.UEDRevision,
						))
					}
				}
			}
		}
	}

	for _, prd := range prdShapes {
		id := strings.ToUpper(prd.id)
		ued, hasUed := uedByID[id]
		if !hasUed {
			problems = append(problems, fmt.Sprintf("契约确认预检：UED 缺少 %s 区块", id))
		}
		block, ok := contractByID[id]
		if !ok {
			problems = append(problems, fmt.Sprintf("契约确认预检：契约缺少 %s 区块", id))
			continue
		}

		prdSpecs := prdFields[id]
		fields := []string{}
		if hasUed {
			for _, field := range ued.fields {
				if field != "" && field != "待补充" {
					fields = appendUniqueString(fields, field)
				}
			}
		}
		if len(fields) == 0 {
			for _, spec := range prdSpecs {
				if spec.name != "" && spec.name != "待补充" {
					fields = appendUniqueString(fields, spec.name)
				}
			}
			if len(fields) == 0 {
				for _, field := range prd.fields {
					if field != "" && field != "待补充" {
						fields = appendUniqueString(fields, field)
					}
				}
			}
		}
		for _, field := range fields {
			if !containsCorrespondingText(field, block.coveredFields) {
				problems = append(problems, fmt.Sprintf("契约确认预检：契约 %s 缺少 UED 字段覆盖「%s」", id, field))
			}
		}

		interactions := []string{}
		if hasUed {
			for _, interaction := range ued.interactions {
				if strings.TrimSpace(interaction) != "" {
					interactions = appendUniqueString(interactions, cleanText(interaction))
				}
			}
		}
		if len(interactions) == 0 {
			for _, interaction := range prd.interactions {
				if strings.TrimSpace(interaction) != "" {
					interactions = appendUniqueString(interactions, cleanText(interaction))
				}
			}
		}
		for _, interaction := range interactions {
			matched := false
			for _, candidate := range block.coveredInteractions {
				if containsCorrespondingText(interaction, []string{candidate}) {
					matched = true
					break
				}
			}
			if !matched {
				problems = append(problems, fmt.Sprintf("契约确认预检：契约 %s 缺少 UED 交互覆盖「%s」", id, interaction))
			}
		}

		requiredFields := []string{}
		for _, spec := range prdSpecs {
			if spec.name != "" && spec.name != "待确认" {
				requiredFields = appendUniqueString(requiredFields, spec.name)
			}
		}
		for _, field := range fields {
			if field != "待确认" {
				requiredFields = appendUniqueString(requiredFields, field)
			}
		}
		for _, field := range requiredFields {
			row, found := findContractFieldRow(block.dataFields, field)
			if !found {
				problems = append(problems, fmt.Sprintf("契约确认预检：契约 %s 数据模型缺少字段「%s」", id, field))
				continue
			}
			expectedValidation := ""
			for _, spec := range prdSpecs {
				if containsCorrespondingText(field, []string{spec.name}) {
					expectedValidation = strings.TrimSpace(spec.validation)
					break
				}
			}
			if expectedValidation != "" && expectedValidation != "—" && expectedValidation != "待确认" {
				if !containsCorrespondingText(expectedValidation, []string{row.validation, row.raw}) {
					problems = append(problems, fmt.Sprintf("契约确认预检：契约 %s 数据模型字段「%s」约束与 PRD 不一致", id, field))
				}
			}
		}
		for _, row := range block.dataFields {
			matched := false
			for _, field := range requiredFields {
				if containsCorrespondingText(field, []string{row.name}) {
					matched = true
					break
				}
			}
			if !matched {
				problems = append(problems, fmt.Sprintf("契约确认预检：契约 %s 数据模型字段「%s」未对应 PRD/UED 字段", id, row.name))
			}
		}
		for _, item := range block.pendingItems {
			problems = append(problems, fmt.Sprintf("契约确认预检：契约 %s 存在待确认项「%s」", id, item))
		}
	}

	for _, block := range contractBlocks {
		if _, ok := prdByID[block.id]; !ok {
			problems = append(problems, fmt.Sprintf("契约确认预检：契约包含 PRD 未定义的 %s 区块", block.id))
		}
	}

	if input.ArchitectureChanged {
		archContent := strings.TrimSpace(input.ArchitectureContent)
		if archContent == "" {
			problems = append(problems, "契约确认预检：涉架构变更的契约确认需要引用或更新 4A 架构章节")
		} else if match := contractUpstreamLine.FindStringSubmatch(archContent); match == nil {
			problems = append(problems, "契约确认预检：4A 架构缺少上游 revision 记录")
		} else {
			header := strings.TrimSpace(match[1])
			hasPRD := strings.TrimSpace(input.PRDDocID) == "" ||
				strings.Contains(header, fmt.Sprintf("PRD %s@%d", strings.TrimSpace(input.PRDDocID), input.PRDRevision))
			hasUED := strings.TrimSpace(input.UEDDocID) == "" ||
				strings.Contains(header, fmt.Sprintf("UED %s@%d", strings.TrimSpace(input.UEDDocID), input.UEDRevision))
			if !hasPRD || !hasUED {
				problems = append(problems, "契约确认预检：4A 架构依据的上游 revision 已变更，请更新或重新生成 4A 架构")
			}
		}
	}

	sort.Strings(problems)
	return problems
}

var g5DecisionKnowledgeID = regexp.MustCompile(`^[A-Za-z]+-\d+$`)

// G5KnowledgeProblems lists unresolved OQ / unconfirmed knowledge referenced
// by the requirement's source trace unless the analysis decision records an
// explicit disposition for the entry.
func G5KnowledgeProblems(description string, comments []string, knowledge map[string]string) []string {
	trace := ParseSourceTrace(description)
	decision := ParseAnalysisDecision(description, comments)
	problems := []string{}
	for _, rawID := range trace.Knowledge {
		id := strings.TrimSpace(rawID)
		if id == "" || !g5DecisionKnowledgeID.MatchString(id) {
			continue
		}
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
			problems = append(problems, "契约确认预检：未决问题 "+id+" 尚无处理结论或显式豁免")
			continue
		}
		problems = append(problems, "契约确认预检：待确认知识 "+id+" 尚未确认或显式豁免")
	}
	sort.Strings(problems)
	return problems
}
