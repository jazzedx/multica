package requirementmgmt

import (
	"regexp"
	"strings"
)

// MULT-149 P2: standard/lightweight channel selection, lightweight merged
// confirmation rules, merged design template and gate→status sync planning.

const (
	ChannelStandard    = "standard"
	ChannelLightweight = "lightweight"

	StandardChannelWorkflowName    = "标准研发通道"
	LightweightChannelWorkflowName = "轻量研发通道"

	StationAnalysis    = "station_1"
	StationDevelopment = "station_6"
	StationDeliver     = "station_7"
)

// DirectInputStartStatus picks the workflow column a directly entered
// requirement starts in. A workflow that lists the channel's station column
// keeps the station semantics (standard → station_1, lightweight → station_6);
// any other workflow, such as the workspace Default, falls back to the
// workflow's own start column so entry works for projects on any workflow.
func DirectInputStartStatus(requirementType string, has func(string) bool, defaultStatus string) string {
	preferred := StationAnalysis
	if strings.TrimSpace(requirementType) == RequirementTypeLightweight {
		preferred = StationDevelopment
	}
	if has == nil || has(preferred) {
		return preferred
	}
	return defaultStatus
}

var gateStatusKeys = map[string]string{
	GateRange:    GateRange,
	GatePRD:      GatePRD,
	GateDesign:   GateDesign,
	GateContract: GateContract,
}

// GateStatusKey returns the workbench gate column that a G2–G5 approval moves
// the issue to; empty for dev gates and unknown gates.
func GateStatusKey(gateID string) string {
	return gateStatusKeys[strings.TrimSpace(gateID)]
}

// SelectChannel picks the workflow channel from the requirement type and labels.
func SelectChannel(requirementType string, labels []string) string {
	if strings.TrimSpace(requirementType) == RequirementTypeLightweight {
		return ChannelLightweight
	}
	for _, label := range labels {
		trimmed := strings.ToLower(strings.TrimSpace(label))
		if trimmed == "轻量" || trimmed == "lightweight" || strings.Contains(trimmed, "轻量") {
			return ChannelLightweight
		}
	}
	return ChannelStandard
}

// ChannelWorkflowName returns the workflow name for a channel.
func ChannelWorkflowName(channel string) string {
	if channel == ChannelLightweight {
		return LightweightChannelWorkflowName
	}
	return StandardChannelWorkflowName
}

// AnalysisGateAllowed reports whether a requirement type may confirm gateID
// among the G2–G5 analysis gates. Lightweight requirements use one merged
// G3/G4 confirmation on gate_4 and skip G2, G3 and G5.
func AnalysisGateAllowed(requirementType, gateID string) bool {
	gateID = strings.TrimSpace(gateID)
	if strings.TrimSpace(requirementType) == RequirementTypeLightweight {
		return gateID == GateDesign
	}
	_, ok := gateStatusKeys[gateID]
	return ok
}

// ChannelGateProblems validates a G2–G5 approval against the channel rules.
func ChannelGateProblems(requirementType, gateID string, approvedGates []string) []string {
	if strings.TrimSpace(requirementType) == RequirementTypeLightweight {
		if strings.TrimSpace(gateID) != GateDesign {
			return []string{"轻量通道仅需一次合并设计确认（同时覆盖 PRD 与设计），跳过范围确认与契约确认"}
		}
		return nil
	}
	return AnalysisGateProblems(gateID, approvedGates)
}

// GateArtifactProblemsForType applies the channel's artifact requirement: the
// lightweight merged design is one PRD document and needs no separate UED.
func GateArtifactProblemsForType(requirementType, gateID string, artifacts []RequirementArtifact, architectureChanged bool) []string {
	if strings.TrimSpace(requirementType) == RequirementTypeLightweight && strings.TrimSpace(gateID) == GateDesign {
		report := AnalysisArtifacts(artifacts)
		if report.CurrentPRD == nil {
			return []string{"轻量合并设计确认需要已登记的合并设计稿（PRD）"}
		}
		return nil
	}
	return GateArtifactProblems(gateID, artifacts, architectureChanged)
}

// LightweightDesignTemplate is the merged PRD + key states + contract fields
// design document used by the lightweight channel.
func LightweightDesignTemplate() string {
	return `# [需求名称] 轻量设计稿

- 项目：
- 关联需求：
- 文档类型：PRD
- 状态/版本说明：AI 草稿

## 正文

### REQ-001 [需求条目]
- 验收标准：
  - GWT-001：Given [前置条件] When [触发动作] Then [可验证结果]
- 关键状态：
  - 正常：
  - 空状态：
  - 加载中：
  - 异常：
  - 边界：
- 契约字段：
  - 字段名 | 控件类型 | 校验约束 | 来源知识条目
`
}

var (
	lightweightReqHeading = regexp.MustCompile(`(?m)^#{2,6}\s+((?:REQ|SPEC)-\d+)`)
	lightweightContractField = regexp.MustCompile(`(?m)^\s*[-*+]\s*契约字段\s*[：:]\s*$`)
	lightweightBullet = regexp.MustCompile(`(?m)^\s*[-*+]\s+(.+)$`)
)

// LightweightDesignProblems auto-checks a lightweight merged design document:
// PRD requirement entries with acceptance criteria, the five key states and
// embedded contract fields.
func LightweightDesignProblems(content string) []string {
	problems := []string{}
	if !lightweightReqHeading.MatchString(content) {
		problems = append(problems, "轻量设计稿缺少 REQ 需求条目")
	}
	if !strings.Contains(content, "验收标准") {
		problems = append(problems, "轻量设计稿缺少验收标准")
	}
	for _, state := range []string{"正常", "空状态", "加载中", "异常", "边界"} {
		if !strings.Contains(content, state) {
			problems = append(problems, "轻量设计稿缺少关键态："+state)
		}
	}
	if !lightweightContractField.MatchString(content) {
		problems = append(problems, "轻量设计稿缺少内嵌契约字段")
	} else if !lightweightHasContractRow(content) {
		problems = append(problems, "轻量设计稿的契约字段为空")
	}
	return problems
}

func lightweightHasContractRow(content string) bool {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	section := false
	for _, raw := range lines {
		trimmed := strings.TrimSpace(raw)
		if lightweightContractField.MatchString(raw) {
			section = true
			continue
		}
		if !section {
			continue
		}
		if strings.HasPrefix(trimmed, "#") || (trimmed != "" && !strings.HasPrefix(trimmed, "-") && !strings.HasPrefix(trimmed, "*") && !strings.HasPrefix(trimmed, "+")) {
			section = false
			continue
		}
		if match := lightweightBullet.FindStringSubmatch(raw); match != nil {
			if strings.TrimSpace(match[1]) != "" && !strings.HasPrefix(strings.TrimSpace(match[1]), "字段名") {
				return true
			}
		}
	}
	return false
}

// GateSyncNode is one issue in a requirement tree.
type GateSyncNode struct {
	ID    string
	Level string
}

// GateStatusWrite is one planned issue status update.
type GateStatusWrite struct {
	ID     string
	Status string
}

// PlanGateSync computes the issue status writes after a G2–G5 approval:
// standard G2–G4 move root and L1 children to gate_2–gate_4; G5 moves root to
// gate_5 and hands L1 children to station_6; the lightweight merged G3/G4
// confirmation on gate_4 moves root and L1 children directly to station_7.
// Dev gates and channels' skipped gates write nothing.
func PlanGateSync(requirementType, gateID string, root GateSyncNode, children []GateSyncNode) []GateStatusWrite {
	gateID = strings.TrimSpace(gateID)
	if strings.TrimSpace(requirementType) == RequirementTypeLightweight {
		if gateID != GateDesign {
			return nil
		}
		writes := []GateStatusWrite{}
		if root.ID != "" {
			writes = append(writes, GateStatusWrite{ID: root.ID, Status: StationDeliver})
		}
		for _, child := range children {
			if child.ID == "" || !syncsAsL1(child.Level) {
				continue
			}
			writes = append(writes, GateStatusWrite{ID: child.ID, Status: StationDeliver})
		}
		return writes
	}
	target := GateStatusKey(gateID)
	if target == "" {
		return nil
	}
	writes := []GateStatusWrite{}
	if root.ID != "" {
		writes = append(writes, GateStatusWrite{ID: root.ID, Status: target})
	}
	for _, child := range children {
		if child.ID == "" || !syncsAsL1(child.Level) {
			continue
		}
		status := target
		if gateID == GateContract {
			status = StationDevelopment
		}
		writes = append(writes, GateStatusWrite{ID: child.ID, Status: status})
	}
	return writes
}

func syncsAsL1(level string) bool {
	trimmed := strings.TrimSpace(level)
	return trimmed == "" || trimmed == LevelFeatureStory
}
