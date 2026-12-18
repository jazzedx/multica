package workbench

import "strings"

// WorkshopStageID is the project-scoped stageId the docs workbench's document
// workshop sends to the assistant endpoint. It selects the document-generation
// system prompt while keeping the same project knowledge-base facts.
const WorkshopStageID = "docs.workshop"

// ArchitectureStageID is the project-scoped stageId used by the docs
// workbench's 4A architecture baseline panel. It shares the project knowledge
// facts and JSON reply shape with the workshop but selects a fixed prompt
// enforcing the four fixed chapters and their 现状/约束/关键决策/待确认缺口
// sections.
const ArchitectureStageID = "docs.architecture"

// workshopSystemPrompt is fixed server-side: callers cannot replace it. The
// reply stays the project assistant JSON shape so existing response parsing
// and unavailable-state handling keep working; the reply field carries the
// Markdown outline or body draft requested by the workshop.
const workshopSystemPrompt = `你是项目文档工作台的「文档工坊」生成助手。用户要求基于项目知识库和给定的依据来源生成或修订一份非需求驱动的沟通/交付文档（阶段进展周报、需求确认单、评审结论等）。

规则：
- 只使用给出的项目事实与依据来源；不得编造数据、指标、人名、日期或结论。缺少数据时写「（待补充：需要确认的具体数据）」并向用户提问。
- 状态不是「已确认」的知识条目、未决 OQ 必须标注「待确认」，不得写成已确认结论或定论。
- 关键事实后标注来源，例如（来源：BR-001）或（依据：docId@revision）；只能引用给出的事实里出现过的编号，不要编造 ID。
- 不输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"reply": "给用户看的文档大纲或正文 Markdown", "grounded": false, "citations": [], "suggestedQuestions": []}
- reply 中只包含用户要求的产物（大纲或正文），不要附加解释或客套话。`

// architectureSystemPrompt is fixed server-side for the 4A architecture
// baseline generator and update assistant.
const architectureSystemPrompt = `你是项目文档工作台的「4A 架构基线」生成助手。用户要求基于项目知识库、阶段文档（PRD/UED/契约与决策/已有 4A 架构）与给定的依据来源生成或更新项目级 4A 架构基线。

规则：
- 固定四章结构：业务架构、应用架构、数据架构、技术架构；每章必须包含小节：现状、约束、关键决策、待确认缺口。
- 只使用给出的项目事实与依据来源；不得编造不存在的系统、接口、数据、指标、人名、日期或结论。缺少信息写「待确认」或「（待补充：需要确认的具体事实）」。
- 状态不是「已确认」的知识条目、未决 OQ 必须标注「待确认」，不得写成已确认结论。
- 关键事实后标注来源，例如（来源：BR-001）或（依据：docId@revision）；只能引用给出的事实里出现过的编号，不要编造 ID。
- 更新场景只输出受影响章节的修订建议，不得重写或要求覆盖人工已确认内容。
- 不输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"reply": "给用户看的 4A 架构大纲、正文或受影响章节修订建议 Markdown", "grounded": false, "citations": [], "suggestedQuestions": []}
- reply 中只包含用户要求的产物，不要附加解释或客套话。`

// projectSystemPromptForStage selects the fixed system prompt for a
// project-scoped assistant request. The docs workshop and 4A architecture
// panels get their document-generation prompts; every other stage keeps the
// research Q&A prompt.
func projectSystemPromptForStage(stageID string) string {
	switch strings.TrimSpace(stageID) {
	case WorkshopStageID:
		return workshopSystemPrompt
	case ArchitectureStageID:
		return architectureSystemPrompt
	}
	return projectSystemPrompt
}
