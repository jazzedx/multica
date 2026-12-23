package workbench

import "strings"

// Assistant kinds are the server-owned identity of one workbench assistant
// call site. Bindings are stored per kind, so a workspace can point, say, the
// requirement analysis assistant at a dedicated agent while every other
// assistant keeps the default Mika agent. The list is the single source the
// config page renders from: adding a kind here is enough to expose it.
const (
	KindResearchQuestion      = "research_question"
	KindKnowledgeDrafts       = "knowledge_drafts"
	KindGapScan               = "gap_scan"
	KindRequirementAnalysis   = "requirement_analysis"
	KindWorkshopAssistant     = "workshop_assistant"
	KindArchitectureAssistant = "architecture_assistant"
	KindResearchReport        = "research_report"
	KindResearchMeeting       = "research_meeting"
)

// AssistantKind describes one configurable assistant kind.
type AssistantKind struct {
	Kind        string `json:"kind"`
	Group       string `json:"group"`
	GroupLabel  string `json:"groupLabel"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

// AssistantKinds is the ordered assistant kind registry. Group order and kind
// order within a group are the display order.
var AssistantKinds = []AssistantKind{
	{
		Kind:        KindResearchQuestion,
		Group:       "research",
		GroupLabel:  "调研工作台",
		Name:        "调研问答助手",
		Description: "基于需求项事实或项目知识库回答问题，是调研工作台的默认问答入口。",
	},
	{
		Kind:        KindKnowledgeDrafts,
		Group:       "research",
		GroupLabel:  "调研工作台",
		Name:        "知识草稿助手",
		Description: "从选定的项目素材中抽取待确认的业务知识草稿。",
	},
	{
		Kind:        KindGapScan,
		Group:       "research",
		GroupLabel:  "调研工作台",
		Name:        "主动追问 / 缺口扫描",
		Description: "扫描项目素材与知识条目，找出缺失信息并生成待追问问题。",
	},
	{
		Kind:        KindResearchReport,
		Group:       "research",
		GroupLabel:  "调研工作台",
		Name:        "调研成稿助手",
		Description: "基于调研素材与业务知识生成或修订正式调研报告、访谈成稿。",
	},
	{
		Kind:        KindResearchMeeting,
		Group:       "research",
		GroupLabel:  "调研工作台",
		Name:        "会议纪要助手",
		Description: "基于会议或访谈素材生成或修订结构化会议纪要与总结。",
	},
	{
		Kind:        KindRequirementAnalysis,
		Group:       "docs",
		GroupLabel:  "文档工作台",
		Name:        "需求分析助手",
		Description: "在需求分析（范围确认）中回答问题，并给出范围、排除项、OQ 与知识回写建议。",
	},
	{
		Kind:        KindWorkshopAssistant,
		Group:       "docs",
		GroupLabel:  "文档工作台",
		Name:        "文档工坊成稿 / 修订助手",
		Description: "基于项目知识库生成或修订周报、评审结论、用户手册等交付文档。",
	},
	{
		Kind:        KindArchitectureAssistant,
		Group:       "docs",
		GroupLabel:  "文档工作台",
		Name:        "4A 架构基线助手",
		Description: "生成或更新项目级 4A 架构基线（业务 / 应用 / 数据 / 技术架构）。",
	},
}

// assistantKindByID returns the registry entry for a kind.
func assistantKindByID(kind string) (AssistantKind, bool) {
	for _, item := range AssistantKinds {
		if item.Kind == kind {
			return item, true
		}
	}
	return AssistantKind{}, false
}

// stageAssistantKind maps a project-scoped assistant stage token to its
// assistant kind. Unknown/empty stages use the research Q&A assistant.
func stageAssistantKind(stageID string) string {
	switch strings.TrimSpace(stageID) {
	case analysisStageID:
		return KindRequirementAnalysis
	case WorkshopStageID:
		return KindWorkshopAssistant
	case ArchitectureStageID:
		return KindArchitectureAssistant
	case ResearchReportStageID:
		return KindResearchReport
	case ResearchMeetingStageID:
		return KindResearchMeeting
	default:
		return KindResearchQuestion
	}
}

// requestAssistantKinds returns every assistant kind one decoded request will
// invoke. An auto request can fan out to several capabilities, so its steps
// are routed the same way submitAutoIntent routes them.
func requestAssistantKinds(request Request) []string {
	switch request.Intent {
	case IntentGapQuestions:
		return []string{KindGapScan}
	case IntentExtractDrafts:
		return []string{KindKnowledgeDrafts}
	case IntentImportResources:
		return []string{KindResearchQuestion}
	case IntentAuto:
		steps, ok := ruleIntentSteps(request.Message)
		if !ok || len(steps) == 0 {
			steps = []intentStep{{Intent: IntentQuestion}}
		}
		kinds := make([]string, 0, len(steps))
		for _, step := range steps {
			var kind string
			switch step.Intent {
			case IntentExtractDrafts:
				kind = KindKnowledgeDrafts
			case IntentGapQuestions:
				kind = KindGapScan
			default:
				kind = stageAssistantKind(request.StageID)
			}
			if kind != "" && !containsString(kinds, kind) {
				kinds = append(kinds, kind)
			}
		}
		return kinds
	default:
		if !request.issue.Valid {
			return []string{stageAssistantKind(request.StageID)}
		}
		if strings.TrimSpace(request.StageID) == analysisStageID {
			return []string{KindRequirementAnalysis}
		}
		return []string{KindResearchQuestion}
	}
}

func containsString(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}
