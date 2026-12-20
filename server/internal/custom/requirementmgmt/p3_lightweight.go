package requirementmgmt

import "strings"

// MULT-150 P3: lightweight-channel end-to-end plan. A natural-language entry
// reaches online delivery through the existing status spine only: the
// lightweight workflow already defines `todo → station_1 → gate_4 →
// station_7 → station_8 → gate_8 → station_9 → archive_confirm`. Human
// operations up to online delivery are two sign-offs (gate_4 merged design,
// gate_8 acceptance) plus at most one clarification, staying within the
// three-operation budget.

const MaxLightweightManualOperations = 3

// LightweightHumanSteps is the maximum human actions from entry to online:
// one clarification plus two gate sign-offs.
type LightweightFlowStep struct {
	Key          string `json:"key"`
	Label        string `json:"label"`
	Handler      string `json:"handler"` // member | agent | none
	HumanStep    bool   `json:"humanStep"`
	BeforeLive   bool   `json:"beforeLive"`
	GateID       string `json:"gateId,omitempty"`
	Instructions string `json:"instructions,omitempty"`
}

type LightweightFlowPlan struct {
	Channel                string                `json:"channel"`
	StatusKeys             []string              `json:"statusKeys"`
	Steps                  []LightweightFlowStep `json:"steps"`
	SignoffGateIDs         []string              `json:"signoffGateIds"`
	ClarificationBudget    int                   `json:"clarificationBudget"`
	MaxHumanOperations     int                   `json:"maxHumanOperations"`
	ManualOperationsToLive int                   `json:"manualOperationsToLive"`
}

var existingSpineStatusKeys = map[string]bool{
	"backlog": true, "todo": true, "cancelled": true, "done": true,
	"station_1": true, "station_2": true, "station_3": true, "station_4": true,
	"station_5": true, "station_6": true, "station_7": true, "station_8": true,
	"station_9": true,
	"gate_1":    true, "gate_2": true, "gate_3": true, "gate_4": true,
	"gate_5": true, "gate_6": true, "gate_7": true, "gate_8": true, "gate_9": true,
	"released": true, "archive_summary": true, "archive_confirm": true, "archived": true,
}

// ExistingStatusSpine returns the status keys P3 may use. P3 never introduces
// a new status key: every flow step maps onto this fixed spine.
func ExistingStatusSpine() []string {
	out := make([]string, 0, len(existingSpineStatusKeys))
	for _, key := range []string{
		"backlog", "todo", "station_1", "gate_1", "station_2", "gate_2", "station_3",
		"gate_3", "station_4", "gate_4", "station_5", "gate_5", "station_6", "gate_6",
		"station_7", "gate_7", "station_8", "gate_8", "station_9", "gate_9", "released",
		"archive_summary", "archive_confirm", "archived", "done", "cancelled",
	} {
		if existingSpineStatusKeys[key] {
			out = append(out, key)
		}
	}
	return out
}

// LightweightEndToEndPlan returns the lightweight channel's steps. Human
// sign-offs before online delivery are exactly gate_4 and gate_8; one
// clarification is reserved so the total stays at three.
func LightweightEndToEndPlan() LightweightFlowPlan {
	steps := []LightweightFlowStep{
		{Key: "todo", Label: "Story 级入口（待办）", Handler: "none"},
		{Key: "station_1", Label: "Story 需求分析/拆分", Handler: "agent"},
		{
			Key:          "gate_4",
			Label:        "合并设计确认（G3 PRD + G4 UED）",
			Handler:      "member",
			HumanStep:    true,
			BeforeLive:   true,
			GateID:       GateDesign,
			Instructions: "一次确认同时覆盖 G3 PRD 与 G4 设计（含关键状态与内嵌契约字段）",
		},
		{Key: "station_7", Label: "开发", Handler: "agent"},
		{Key: "station_8", Label: "业务测试", Handler: "agent"},
		{
			Key:        "gate_8",
			Label:      "人工审核（验收确认）",
			Handler:    "member",
			HumanStep:  true,
			BeforeLive: true,
			GateID:     GateAcceptance,
		},
		{Key: "station_9", Label: "合并上线", Handler: "agent"},
		{
			Key:        "archive_confirm",
			Label:      "复盘确认",
			Handler:    "member",
			HumanStep:  true,
			BeforeLive: false,
		},
	}
	plan := LightweightFlowPlan{
		Channel:             ChannelLightweight,
		Steps:               steps,
		SignoffGateIDs:      []string{GateDesign, GateAcceptance},
		ClarificationBudget: 1,
		MaxHumanOperations:  MaxLightweightManualOperations,
	}
	for _, step := range steps {
		plan.StatusKeys = append(plan.StatusKeys, step.Key)
		if step.HumanStep && step.BeforeLive {
			plan.ManualOperationsToLive++
		}
	}
	return plan
}

// ValidateLightweightPlan verifies that every step uses an existing spine
// status key and that human operations to online plus one clarification stay
// within the three-operation budget.
func ValidateLightweightPlan(plan LightweightFlowPlan) []string {
	problems := []string{}
	if plan.Channel != ChannelLightweight {
		problems = append(problems, "轻量流程通道必须为 lightweight")
	}
	keys := map[string]bool{}
	for _, step := range plan.Steps {
		key := strings.TrimSpace(step.Key)
		if !existingSpineStatusKeys[key] {
			problems = append(problems, "未知状态键（必须来自既有状态脊柱）："+step.Key)
		}
		keys[key] = true
	}
	for _, gateID := range plan.SignoffGateIDs {
		if !existingSpineStatusKeys[gateID] {
			problems = append(problems, "签认门禁必须来自既有状态脊柱："+gateID)
		}
	}
	humanToLive := 0
	for _, step := range plan.Steps {
		if step.HumanStep && step.BeforeLive {
			humanToLive++
		}
	}
	budget := plan.ClarificationBudget
	if budget < 0 {
		budget = 0
	}
	if humanToLive+budget > plan.MaxHumanOperations {
		problems = append(problems, "轻量流程人工操作超过 3 次上限")
	}
	if humanToLive > plan.MaxHumanOperations {
		problems = append(problems, "轻量流程到上线的人工签认已超过 3 次上限")
	}
	return problems
}
