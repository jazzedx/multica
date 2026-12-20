package requirementmgmt

import (
	"fmt"
	"strings"
)

// MULT-150 P3: per-gate DoR precheck (G1–G9). The report separates passes,
// missing items and risks, carries evidence links, and exposes only the
// exception items (missing / risk / disputed) for the human sign-off card.
// Precheck never approves a gate: the gate handler stays member-only and an
// unsigned gate is never passed.

const (
	PrecheckPass     = "pass"
	PrecheckMissing  = "missing"
	PrecheckRisk     = "risk"
	PrecheckDisputed = "disputed"

	PrecheckConclusionPass      = "pass"
	PrecheckConclusionBlocked   = "blocked"
	PrecheckConclusionAttention = "attention"
)

type GateEvidenceLink struct {
	Label string `json:"label"`
	Link  string `json:"link"`
}

type GatePrecheckItem struct {
	ID                   string             `json:"id"`
	Key                  string             `json:"key"`
	Checklist            string             `json:"checklist"`
	Category             string             `json:"category"`
	Status               string             `json:"status"`
	Detail               string             `json:"detail,omitempty"`
	Evidence             []GateEvidenceLink `json:"evidence"`
	RequiresConfirmation bool               `json:"requiresConfirmation"`
}

type GatePrecheckReport struct {
	Available       bool               `json:"available"`
	Degraded        bool               `json:"degraded"`
	Reason          string             `json:"reason,omitempty"`
	Retryable       bool               `json:"retryable,omitempty"`
	GateID          string             `json:"gateId"`
	GateTitle       string             `json:"gateTitle"`
	RequirementType string             `json:"requirementType"`
	Conclusion      string             `json:"conclusion"`
	Passed          int                `json:"passed"`
	Missing         int                `json:"missing"`
	Risks           int                `json:"risks"`
	Disputed        int                `json:"disputed"`
	Items           []GatePrecheckItem `json:"items"`
	SignoffItems    []GatePrecheckItem `json:"signoffItems"`
	Evidence        []GateEvidenceLink `json:"evidence"`
}

type PrecheckChild struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Level       string `json:"level"`
	Description string `json:"description,omitempty"`
}

// GatePrecheckInput is all the issue evidence the DoR precheck reads. It is
// assembled by the thin handler from the issue timeline/docs; tests can build
// it directly without a database or an external model.
type GatePrecheckInput struct {
	RequirementType     string                `json:"requirementType"`
	GateID              string                `json:"gateId"`
	Description         string                `json:"description"`
	Comments            []string              `json:"comments"`
	ApprovedGates       []string              `json:"approvedGates"`
	Children            []PrecheckChild       `json:"children"`
	Tasks               []TaskCardTrace       `json:"tasks,omitempty"`
	Artifacts           []RequirementArtifact `json:"artifacts,omitempty"`
	PRDContent          string                `json:"prdContent,omitempty"`
	UEDContent          string                `json:"uedContent,omitempty"`
	ContractContent     string                `json:"contractContent,omitempty"`
	ArchitectureContent string                `json:"architectureContent,omitempty"`
	PRDDocID            string                `json:"prdDocId,omitempty"`
	UEDDocID            string                `json:"uedDocId,omitempty"`
	ContractDocID       string                `json:"contractDocId,omitempty"`
	ArchitectureDocID   string                `json:"architectureDocId,omitempty"`
	PRDRevision         int64                 `json:"prdRevision,omitempty"`
	UEDRevision         int64                 `json:"uedRevision,omitempty"`
	KnowledgeStatus     map[string]string     `json:"knowledgeStatus,omitempty"`
	MaterialIDs         []string              `json:"materialIds,omitempty"`
	ArchitectureChanged bool                  `json:"architectureChanged,omitempty"`
	Disputed            []string              `json:"disputed,omitempty"`
	Risks               []string              `json:"risks,omitempty"`
}

type gateChecklistItem struct {
	key      string
	text     string
	category string
}

var gateChecklists = map[string][]gateChecklistItem{
	"gate_1": {
		{"trace", "调研材料齐全且来源可追溯", MissingCategoryTrace},
		{"pending", "待确认信息已有明确结论或标注", MissingCategoryKnowledge},
	},
	GateRange: {
		{"scope", "需求范围明确", MissingCategoryScope},
		{"exclusions", "排除项明确", MissingCategoryScope},
		{"split", "L0 拆分清单已签认（L1 子 Issue 可独立验收与交付，禁止按技术层拆分）", MissingCategorySplit},
		{"invest", "INVEST 检查结果已记录", MissingCategorySplit},
		{"nfr", "NFR 六项已记录并在 L1 标注受影响质量属性", MissingCategorySplit},
		{"knowledge", "待确认知识与未决问题已有结论或显式豁免", MissingCategoryKnowledge},
	},
	GatePRD: {
		{"acceptance", "PRD 覆盖需求条目，每条 REQ 有可验证验收标准", MissingCategoryAcceptance},
		{"artifact", "PRD 阶段文档已登记", MissingCategoryArtifact},
		{"knowledge", "知识条目与素材引用可追溯", MissingCategoryKnowledge},
	},
	GateDesign: {
		{"design", "UED 交互规则与 PRD 字段一致", MissingCategoryDesign},
		{"states", "正常/空状态/加载中/异常/边界状态覆盖完整", MissingCategoryDesign},
		{"artifact", "设计阶段文档已登记", MissingCategoryArtifact},
	},
	GateContract: {
		{"contract", "接口契约与数据模型已登记且与上游一致", MissingCategoryArtifact},
		{"architecture", "ADR/4A 架构影响已确认", MissingCategoryArtifact},
		{"knowledge", "待确认知识已有结论或豁免", MissingCategoryKnowledge},
		{"order", "前置分析门禁已通过", MissingCategoryOther},
	},
	GateGranularity: {
		{"split", "任务拆分可独立交付与验收", MissingCategorySplit},
		{"dependency", "依赖与排期已记录", MissingCategoryOther},
		{"order", "前置门禁已通过", MissingCategoryOther},
	},
	GateTestReady: {
		{"dev", "开发与单元测试完成", MissingCategoryTesting},
		{"self-test", "修改文件清单与自测记录齐全", MissingCategoryTesting},
		{"order", "前置门禁已通过", MissingCategoryOther},
	},
	GateAcceptance: {
		{"gwt", "GWT 验收条目全部被 L2 任务覆盖且任务卡可追溯", MissingCategoryAcceptance},
		{"test-evidence", "业务测试用例与执行证据齐全", MissingCategoryTesting},
		{"defects", "缺陷与遗留问题已有结论", MissingCategoryTesting},
		{"order", "前置门禁已通过", MissingCategoryOther},
	},
	GateRelease: {
		{"merge", "关联 MR 已合并或明确关闭原因", MissingCategoryRelease},
		{"release", "上线/回滚记录已登记", MissingCategoryRelease},
		{"order", "前置门禁已通过", MissingCategoryOther},
	},
}

var gateTitlesP3 = map[string]string{
	"gate_1":        "G1 材料确认",
	GateRange:       "G2 范围确认",
	GatePRD:         "G3 PRD 确认",
	GateDesign:      "G4 设计确认",
	GateContract:    "G5 契约确认",
	GateGranularity: "G6 粒度确认",
	GateTestReady:   "G7 提测确认",
	GateAcceptance:  "G8 验收确认",
	GateRelease:     "G9 发布确认",
}

func gatePrecheckTitle(gateID string) string {
	return gateTitlesP3[strings.TrimSpace(gateID)]
}

// ValidGateID reports whether gateID is one of G1–G9 on the existing spine.
func ValidGateID(gateID string) bool {
	_, ok := gateTitlesP3[strings.TrimSpace(gateID)]
	return ok
}

func containsAnyText(text string, needles ...string) bool {
	for _, needle := range needles {
		if needle != "" && strings.Contains(text, needle) {
			return true
		}
	}
	return false
}

func problemIsRisk(problem string) bool {
	return containsAnyText(problem, "需复核", "已修订", "存在风险", "风险提示")
}

func gatePrecheckMaterials(input GatePrecheckInput) map[string]bool {
	materials := map[string]bool{}
	for _, id := range input.MaterialIDs {
		if trimmed := strings.ToUpper(strings.TrimSpace(id)); trimmed != "" {
			materials[trimmed] = true
		}
	}
	return materials
}

// collectGateProblems runs the gate-specific rule set from P1/P2 and returns
// the missing problems. Risks are collected separately so the report can show
// 通过 / 缺项 / 风险 distinctly.
func collectGateProblems(input GatePrecheckInput) (missing []string, risks []string) {
	gateID := strings.TrimSpace(input.GateID)
	requirementType := strings.TrimSpace(input.RequirementType)
	if requirementType == "" {
		requirementType = RequirementTypeStandard
	}
	if _, ok := gateChecklists[gateID]; !ok {
		return []string{"未知门禁：" + gateID}, nil
	}
	combined := strings.Join([]string{
		input.Description,
		strings.Join(input.Comments, "\n"),
		input.PRDContent,
		input.UEDContent,
		input.ContractContent,
		input.ArchitectureContent,
	}, "\n")
	knowledge := input.KnowledgeStatus
	if knowledge == nil {
		knowledge = map[string]string{}
	}
	problems := []string{}
	add := func(items ...string) {
		for _, item := range items {
			if trimmed := strings.TrimSpace(item); trimmed != "" {
				problems = append(problems, trimmed)
			}
		}
	}

	switch gateID {
	case "gate_1":
		trace := ParseSourceTrace(input.Description)
		if !trace.Present && len(input.MaterialIDs) == 0 {
			add("G1 预检：缺少来源追溯或调研材料")
		}
	case GateRange, GatePRD, GateDesign, GateContract:
		add(ChannelGateProblems(requirementType, gateID, input.ApprovedGates)...)
		add(GateArtifactProblemsForType(requirementType, gateID, input.Artifacts, input.ArchitectureChanged)...)
		switch gateID {
		case GateRange:
			add(G2RangeProblems(input.Description, input.Comments, knowledge)...)
			add(G2SplitPackageProblems(input.Description, input.Comments, len(input.Children))...)
		case GatePRD:
			add(PRDApprovalProblems(input.PRDContent)...)
			add(G3PRDProblems(input.PRDContent, knowledge, gatePrecheckMaterials(input))...)
		case GateDesign:
			if requirementType == RequirementTypeLightweight {
				add(LightweightDesignProblems(input.PRDContent)...)
			} else {
				if input.PRDContent == "" {
					add("G4 预检：需要已登记的 PRD 阶段文档")
				}
				if input.UEDContent != "" && input.PRDContent != "" {
					add(G4UEDProblems(input.UEDContent, input.PRDContent, input.PRDDocID, input.PRDRevision)...)
				}
			}
		case GateContract:
			if input.PRDContent != "" && input.UEDContent != "" && input.ContractContent != "" {
				add(G5ContractProblems(G5ContractInput{
					PRDContent:          input.PRDContent,
					UEDContent:          input.UEDContent,
					ContractContent:     input.ContractContent,
					ArchitectureContent: input.ArchitectureContent,
					PRDDocID:            input.PRDDocID,
					PRDRevision:         input.PRDRevision,
					UEDDocID:            input.UEDDocID,
					UEDRevision:         input.UEDRevision,
					ArchitectureChanged: input.ArchitectureChanged,
				})...)
			}
			add(G5KnowledgeProblems(input.Description, input.Comments, knowledge)...)
		}
	case GateGranularity, GateTestReady, GateAcceptance, GateRelease:
		add(DevGateProblems(gateID, requirementType, input.ApprovedGates)...)
		switch gateID {
		case GateGranularity:
			if len(input.Children) == 0 {
				add("G6 预检：至少需要拆分出一个可独立交付的子任务")
			}
			if !containsAnyText(combined, "依赖", "排期", "里程碑") {
				add("G6 预检：缺少依赖与排期记录")
			}
		case GateTestReady:
			if !containsAnyText(combined, "自测", "单元测试", "修改文件", "测试记录") {
				add("G7 预检：缺少开发自测与修改文件清单记录")
			}
		case GateAcceptance:
			if strings.TrimSpace(input.PRDContent) == "" {
				add("G8 预检：需要已登记的 PRD 阶段文档以核对 GWT 覆盖")
			} else {
				entries := ParseGWTEntries(input.PRDContent)
				tasks := input.Tasks
				if len(tasks) == 0 {
					for _, child := range input.Children {
						if child.Level == "" || child.Level == LevelTask {
							tasks = append(tasks, ParseTaskCardTrace(child.ID, child.Title, child.Description))
						}
					}
				}
				if len(tasks) > 0 {
					add(G8UncoveredGWTProblems(entries, tasks)...)
					add(TaskTraceProblems(TaskTraceInput{
						Tasks:           tasks,
						Entries:         entries,
						ContractVersion: ContractVersionFromPRD(input.PRDContent),
					})...)
				}
			}
			if !containsAnyText(combined, "测试用例", "测试执行", "测试报告", "验收测试") {
				add("G8 预检：缺少业务测试用例与执行证据")
			}
			if !containsAnyText(combined, "缺陷", "遗留问题", "验收结论", "测试结论") {
				add("G8 预检：缺少缺陷与遗留问题结论")
			}
		case GateRelease:
			if !containsAnyText(combined, "MR", "合并") {
				add("G9 预检：缺少关联 MR 合并或明确关闭原因")
			}
			if !containsAnyText(combined, "上线", "发布", "回滚") {
				add("G9 预检：缺少上线/回滚记录")
			}
		}
	}

	seenMissing := map[string]bool{}
	seenRisk := map[string]bool{}
	for _, problem := range problems {
		if problemIsRisk(problem) {
			if !seenRisk[problem] {
				seenRisk[problem] = true
				risks = append(risks, problem)
			}
			continue
		}
		if !seenMissing[problem] {
			seenMissing[problem] = true
			missing = append(missing, problem)
		}
	}
	for _, risk := range input.Risks {
		if trimmed := strings.TrimSpace(risk); trimmed != "" && !seenRisk[trimmed] {
			seenRisk[trimmed] = true
			risks = append(risks, trimmed)
		}
	}
	return missing, risks
}

func artifactDocID(input GatePrecheckInput, kind string) string {
	for i := len(input.Artifacts) - 1; i >= 0; i-- {
		artifact := input.Artifacts[i]
		if strings.ToLower(strings.TrimSpace(artifact.Kind)) == kind && strings.TrimSpace(artifact.DocID) != "" {
			return strings.TrimSpace(artifact.DocID)
		}
	}
	return ""
}

func precheckEvidenceLinks(input GatePrecheckInput) []GateEvidenceLink {
	links := []GateEvidenceLink{}
	seen := map[string]bool{}
	add := func(label, docID string) {
		docID = strings.TrimSpace(docID)
		if docID == "" || seen[docID] {
			return
		}
		seen[docID] = true
		links = append(links, GateEvidenceLink{Label: label, Link: "mention://doc/" + docID})
	}
	prdID := strings.TrimSpace(input.PRDDocID)
	if prdID == "" {
		prdID = artifactDocID(input, "prd")
	}
	add("PRD 阶段文档", prdID)
	uedID := strings.TrimSpace(input.UEDDocID)
	if uedID == "" {
		uedID = artifactDocID(input, "ued")
	}
	add("UED 阶段文档", uedID)
	contractID := strings.TrimSpace(input.ContractDocID)
	if contractID == "" {
		contractID = artifactDocID(input, "contract")
	}
	if contractID == "" {
		contractID = artifactDocID(input, "adr")
	}
	if contractID == "" {
		contractID = artifactDocID(input, "data_model")
	}
	add("契约/数据模型文档", contractID)
	archID := strings.TrimSpace(input.ArchitectureDocID)
	if archID == "" {
		archID = artifactDocID(input, "architecture")
	}
	if archID == "" {
		archID = artifactDocID(input, "4a")
	}
	if archID == "" {
		archID = artifactDocID(input, "arch")
	}
	add("架构文档", archID)
	for _, id := range input.ApprovedGates {
		if ValidGateID(id) {
			// Approved gate comments live on the timeline; the gate id itself
			// is the stable evidence token.
			link := "timeline://gate/" + id
			if !seen[link] {
				seen[link] = true
				links = append(links, GateEvidenceLink{Label: "已通过门禁 " + id, Link: link})
			}
		}
	}
	return links
}

func categoryLabel(category string) string {
	switch category {
	case MissingCategoryScope:
		return "范围/排除项"
	case MissingCategoryAcceptance:
		return "验收标准"
	case MissingCategoryDesign:
		return "交互设计"
	case MissingCategoryArtifact:
		return "阶段文档"
	case MissingCategorySplit:
		return "L0→L1 拆分"
	case MissingCategoryTrace:
		return "来源追溯"
	case MissingCategoryKnowledge:
		return "知识/待确认结论"
	case MissingCategoryTesting:
		return "测试与自测"
	case MissingCategoryRelease:
		return "发布/MR"
	case MissingCategoryMaterial:
		return "调研材料"
	case "risk":
		return "风险"
	case "disputed":
		return "争议项"
	default:
		return "其他"
	}
}

// BuildGatePrecheck produces the structured DoR report for one gate. When the
// AI layer is unavailable it returns the explicit degraded state with no
// conclusion and no items (nothing is reported as passed).
func BuildGatePrecheck(input GatePrecheckInput, ai AIStatus) GatePrecheckReport {
	gateID := strings.TrimSpace(input.GateID)
	requirementType := strings.TrimSpace(input.RequirementType)
	if requirementType == "" {
		requirementType = RequirementTypeStandard
	}
	report := GatePrecheckReport{
		GateID:          gateID,
		GateTitle:       gatePrecheckTitle(gateID),
		RequirementType: requirementType,
		Items:           []GatePrecheckItem{},
		SignoffItems:    []GatePrecheckItem{},
		Evidence:        []GateEvidenceLink{},
		Conclusion:      "",
	}
	if !ai.Available {
		report.Available = false
		report.Degraded = true
		report.Reason = ai.Reason
		report.Retryable = ai.Retryable
		return report
	}
	report.Available = true
	checklist, ok := gateChecklists[gateID]
	if !ok {
		report.Conclusion = PrecheckConclusionBlocked
		report.Items = append(report.Items, GatePrecheckItem{
			ID:                   gateID + "-unknown",
			Key:                  "unknown",
			Checklist:            "门禁编号无效",
			Category:             MissingCategoryOther,
			Status:               PrecheckMissing,
			Detail:               "未知门禁：" + gateID,
			Evidence:             []GateEvidenceLink{},
			RequiresConfirmation: true,
		})
		report.Missing = 1
		report.SignoffItems = append(report.SignoffItems, report.Items[0])
		return report
	}
	evidence := precheckEvidenceLinks(input)
	report.Evidence = evidence
	missing, risks := collectGateProblems(input)

	items := make([]GatePrecheckItem, 0, len(checklist)+len(missing)+len(risks)+len(input.Disputed))
	byCategory := map[string]int{}
	for _, def := range checklist {
		item := GatePrecheckItem{
			ID:        gateID + "-" + def.key,
			Key:       def.key,
			Checklist: def.text,
			Category:  def.category,
			Status:    PrecheckPass,
			Evidence:  append([]GateEvidenceLink{}, evidence...),
		}
		byCategory[def.category] = len(items)
		items = append(items, item)
	}
	attach := func(problem, status string) {
		categories := ClassifyMissingCategories(problem)
		category := categories[0]
		index, ok := byCategory[category]
		if !ok {
			items = append(items, GatePrecheckItem{
				ID:        fmt.Sprintf("%s-extra-%d", gateID, len(items)+1),
				Key:       "extra",
				Checklist: categoryLabel(category),
				Category:  category,
				Status:    status,
				Detail:    problem,
				Evidence:  append([]GateEvidenceLink{}, evidence...),
			})
			byCategory[category] = len(items) - 1
			return
		}
		item := &items[index]
		if item.Status == PrecheckPass {
			item.Status = status
		} else if status == PrecheckRisk && item.Status == PrecheckMissing {
			item.Status = PrecheckRisk
		}
		if item.Detail == "" {
			item.Detail = problem
		} else {
			item.Detail += "；" + problem
		}
	}
	for _, problem := range missing {
		attach(problem, PrecheckMissing)
	}
	for _, problem := range risks {
		attach(problem, PrecheckRisk)
	}
	for _, disputed := range input.Disputed {
		trimmed := strings.TrimSpace(disputed)
		if trimmed == "" {
			continue
		}
		category := ClassifyMissingCategories(trimmed)[0]
		items = append(items, GatePrecheckItem{
			ID:        fmt.Sprintf("%s-disputed-%d", gateID, len(items)+1),
			Key:       "disputed",
			Checklist: categoryLabel("disputed"),
			Category:  category,
			Status:    PrecheckDisputed,
			Detail:    trimmed,
			Evidence:  append([]GateEvidenceLink{}, evidence...),
		})
	}
	for i := range items {
		item := &items[i]
		item.RequiresConfirmation = item.Status != PrecheckPass
		switch item.Status {
		case PrecheckPass:
			report.Passed++
		case PrecheckMissing:
			report.Missing++
			report.SignoffItems = append(report.SignoffItems, *item)
		case PrecheckRisk:
			report.Risks++
			report.SignoffItems = append(report.SignoffItems, *item)
		case PrecheckDisputed:
			report.Disputed++
			report.SignoffItems = append(report.SignoffItems, *item)
		}
	}
	report.Items = append(report.Items, items...)
	switch {
	case report.Missing > 0:
		report.Conclusion = PrecheckConclusionBlocked
	case report.Risks > 0 || report.Disputed > 0:
		report.Conclusion = PrecheckConclusionAttention
	default:
		report.Conclusion = PrecheckConclusionPass
	}
	return report
}

// GateClarificationPrompts turns sign-off exception items into the one-click
// clarification questions the gate page offers.
func GateClarificationPrompts(report GatePrecheckReport) []string {
	if !report.Available {
		return []string{}
	}
	prompts := make([]string, 0, len(report.SignoffItems))
	for _, item := range report.SignoffItems {
		detail := item.Detail
		if detail == "" {
			detail = categoryLabel(item.Category)
		}
		prompts = append(prompts, fmt.Sprintf("「%s」%s：%s", item.Checklist, item.Status, detail))
	}
	return prompts
}

type GateClarificationRequest struct {
	Field string `json:"field"`
	Value string `json:"value"`
}

func appendBody(description, block string) string {
	trimmed := strings.TrimSpace(description)
	if trimmed == "" {
		return block
	}
	return trimmed + "\n\n" + block
}

// ApplyGateClarification applies one human clarification/supplement to the
// precheck input and returns the updated input plus validation problems. The
// caller re-runs BuildGatePrecheck to refresh the checklist (and may persist
// the returned description through the issue update API).
func ApplyGateClarification(input GatePrecheckInput, req GateClarificationRequest) (GatePrecheckInput, []string) {
	field := strings.ToLower(strings.TrimSpace(req.Field))
	value := strings.TrimSpace(req.Value)
	if field == "" {
		return input, []string{"澄清字段不能为空"}
	}
	if value == "" {
		return input, []string{"澄清内容不能为空"}
	}
	updated := input
	switch field {
	case "scope":
		updated.Description = appendBody(updated.Description, "- 范围："+value)
	case "exclusions":
		updated.Description = appendBody(updated.Description, "- 排除项："+value)
	case "trace":
		updated.Description = WithSourceTrace(updated.Description, SourceTraceInput{Source: value})
		if !containsString(updated.MaterialIDs, value) && strings.Contains(value, "MAT-") {
			updated.MaterialIDs = append(append([]string{}, updated.MaterialIDs...), value)
		}
	case "prd":
		if strings.TrimSpace(updated.PRDContent) == "" {
			updated.PRDContent = value
		} else {
			updated.PRDContent = appendBody(updated.PRDContent, value)
		}
	case "ued":
		if strings.TrimSpace(updated.UEDContent) == "" {
			updated.UEDContent = value
		} else {
			updated.UEDContent = appendBody(updated.UEDContent, value)
		}
	case "contract":
		if strings.TrimSpace(updated.ContractContent) == "" {
			updated.ContractContent = value
		} else {
			updated.ContractContent = appendBody(updated.ContractContent, value)
		}
	case "architecture":
		if strings.TrimSpace(updated.ArchitectureContent) == "" {
			updated.ArchitectureContent = value
		} else {
			updated.ArchitectureContent = appendBody(updated.ArchitectureContent, value)
		}
	case "acceptance", "gwt":
		entry := value
		if field == "gwt" && !strings.Contains(strings.ToUpper(entry), "GWT-") {
			id := "GWT-001"
			for _, existing := range ParseGWTEntries(updated.PRDContent) {
				if strings.ToUpper(existing.ID) == id {
					id = fmt.Sprintf("GWT-%03d", len(ParseGWTEntries(updated.PRDContent))+1)
				}
			}
			entry = "- " + id + "：" + value
		}
		if strings.TrimSpace(updated.PRDContent) == "" {
			updated.PRDContent = "### REQ-001 补充验收\n- 验收标准：" + strings.TrimPrefix(entry, "- ")
		} else if field == "gwt" {
			updated.PRDContent = appendBody(updated.PRDContent, entry)
		} else {
			updated.PRDContent = appendBody(updated.PRDContent, "- 验收标准："+entry)
		}
	case "state":
		updated.PRDContent = appendBody(updated.PRDContent, "- 关键状态："+value)
	case "nfr":
		updated.Description = appendBody(updated.Description, "- NFR："+value)
	case "test-evidence":
		updated.Description = appendBody(updated.Description, "- 测试用例与执行证据："+value)
	case "defects":
		updated.Description = appendBody(updated.Description, "- 缺陷与遗留问题结论："+value)
	case "merge":
		updated.Description = appendBody(updated.Description, "- MR 合并记录："+value)
	case "release":
		updated.Description = appendBody(updated.Description, "- 上线/回滚记录："+value)
	case "dependency":
		updated.Description = appendBody(updated.Description, "- 依赖与排期："+value)
	case "self-test":
		updated.Description = appendBody(updated.Description, "- 修改文件清单与自测记录："+value)
	default:
		return input, []string{"未知的澄清字段：" + field}
	}
	return updated, nil
}
