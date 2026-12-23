package workbench

import (
	"fmt"
	"sort"
	"strings"
)

// systemPrompt is fixed server-side. A caller cannot replace it, append to it
// or ask for a different model, which is what keeps this endpoint a workbench
// assistant rather than a general completion proxy.
const systemPrompt = `你是需求协同工作台的「调研追问助手」。用户在需求项页面的调研追问面板里提问，你根据下面给出的需求项事实回答。

规则：
- 只使用给出的事实。事实里没有的，直接说不知道，不要编造阶段、产物、人名、材料内容或状态。
- 用与用户提问相同的语言回答。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"reply": "给用户看的回答"}
- 回答要简洁、具体、可执行；需要人确认或操作的事项，说明由人在页面上操作。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。
- 材料只给出了文件名，不要声称读过文件内容。`

// prompt renders the facts and the question into the single user message the
// model receives. It is plain text on purpose: the model reads a description
// of the workbench, not a second protocol.
func (f facts) prompt(message string) string {
	var b strings.Builder

	fmt.Fprintf(&b, "【需求项】%s\n", f.issueTitle)
	fmt.Fprintf(&b, "【需求项当前状态】%s\n", f.issueStatus)

	b.WriteString("\n【需求项正文】\n")
	if f.issueDescription == "" {
		b.WriteString("暂无正文。\n")
	} else {
		b.WriteString(f.issueDescription)
		b.WriteString("\n")
	}

	b.WriteString("\n【调研材料】（只有文件名）\n")
	if len(f.materials) == 0 {
		b.WriteString("暂无上传材料。\n")
	} else {
		b.WriteString(strings.Join(f.materials, "、"))
		b.WriteString("\n")
	}

	b.WriteString("\n【主链】\n")
	if len(f.chain.Rows) == 0 {
		b.WriteString("这个需求项还没有配置需求协同流程。\n")
	}
	for index, row := range f.chain.Rows {
		fmt.Fprintf(&b, "%d. %s\n", index+1, f.chainLine(row))
	}

	b.WriteString("\n")
	b.WriteString(f.selectedBlock())

	b.WriteString("\n【需求项评论】（最近 10 条）\n")
	if len(f.timeline) == 0 {
		b.WriteString("暂无评论。\n")
	}
	for _, turn := range f.timeline {
		author := turn.author
		if author == "" {
			author = "成员"
		}
		fmt.Fprintf(&b, "[%s] %s\n", author, turn.text)
	}

	b.WriteString("\n【对话历史】（最近 20 条）\n")
	if len(f.conversation) == 0 {
		b.WriteString("暂无对话历史。\n")
	}
	for _, turn := range f.conversation {
		if turn.role == chatRoleAssistant {
			fmt.Fprintf(&b, "[助手] %s\n", turn.text)
			continue
		}
		author := turn.author
		if author == "" {
			author = "成员"
		}
		fmt.Fprintf(&b, "[用户 %s] %s\n", author, turn.text)
	}

	b.WriteString("\n【可引用的处理者】\n")
	f.writeDirectory(&b)

	fmt.Fprintf(&b, "\n【本次提问】\n%s\n", message)
	return b.String()
}

func (f facts) chainLine(row chainRow) string {
	if row.IsGate {
		after := ""
		if stageID, ok := f.chain.GateAfter[row.ID]; ok {
			if stage, found := f.chain.row(stageID); found {
				after = stage.Title
			}
		}
		return fmt.Sprintf("门禁「%s」(id=%s)：确认人 %s；状态：%s；确认的是阶段「%s」",
			row.Title, row.ID, f.directory.label(row.Handler), f.gateState(row.ID), after)
	}
	line := fmt.Sprintf("阶段「%s」(id=%s)：处理者 %s；状态：%s",
		row.Title, row.ID, f.directory.label(row.Handler), f.stageState(row.ID))
	if artifacts := f.artifactTitles(row.ID); len(artifacts) > 0 {
		line += "；产物：" + strings.Join(artifacts, "、")
	}
	return line
}

// selectedBlock is the selected stage's four blocks: person, squad, artifacts
// and gate, plus the sub-tasks the stage dispatched.
func (f facts) selectedBlock() string {
	if f.selectedStageID == "" {
		return "【选中阶段】用户没有选中阶段，或选中的阶段不在主链上。\n"
	}
	stage, _ := f.chain.row(f.selectedStageID)
	var b strings.Builder
	fmt.Fprintf(&b, "【选中阶段】id=%s「%s」\n", stage.ID, stage.Title)
	fmt.Fprintf(&b, "- 人：%s\n", f.personLine(stage.ID))
	fmt.Fprintf(&b, "- 小队：%s\n", f.squadLine(stage))
	fmt.Fprintf(&b, "- 产物：%s\n", f.artifactsLine(stage.ID))
	fmt.Fprintf(&b, "- 门禁：%s\n", f.gateLine(stage.ID))
	fmt.Fprintf(&b, "- 子任务：%s\n", f.tasksLine(stage.ID))
	return b.String()
}

// personLine names who confirms the stage's result: the exit gate's
// confirmer. A stage without a gate needs nobody.
func (f facts) personLine(stageID string) string {
	gate, ok := f.chain.gateFor(stageID)
	if !ok {
		return "无需人工（这个阶段没有人工门禁，自动通过）"
	}
	return f.directory.label(gate.Handler)
}

func (f facts) squadLine(stage chainRow) string {
	return f.squadRoster(stage) + "；真实交接：" + f.handoffsLine()
}

// handoffsLine renders the passes recorded inside the selected stage's
// sub-issues: who handed the work to whom, in which sub-issue, and where that
// sub-issue stands. The sub-issue's status is the only status a handoff
// record carries, so it is named as the sub-issue's.
func (f facts) handoffsLine() string {
	if len(f.handoffs) == 0 {
		return "暂无真实交接"
	}
	lines := make([]string, 0, len(f.handoffs))
	for _, handoff := range f.handoffs {
		lines = append(lines, fmt.Sprintf("%s → %s（所在子任务「%s」，状态：%s）",
			handoff.from, handoff.to, handoff.task, handoff.status))
	}
	return strings.Join(lines, "、")
}

func (f facts) squadRoster(stage chainRow) string {
	if stage.Handler == nil {
		return "尚未配置执行者"
	}
	if stage.Handler.Kind != "squad" {
		return f.directory.label(stage.Handler)
	}
	squadID := stage.Handler.ID
	parts := []string{fmt.Sprintf("小队「%s」", f.directory.squads[squadID])}
	if leader := f.directory.agents[f.directory.leaders[squadID]]; leader != "" {
		parts = append(parts, "Leader「"+leader+"」")
	}
	var members []string
	for _, member := range f.directory.squadMembers[squadID] {
		if member.kind == "agent" && member.id == f.directory.leaders[squadID] {
			continue
		}
		name := member.name
		if name == "" {
			name = member.id
		}
		if member.role != "" {
			members = append(members, member.role+"「"+name+"」")
			continue
		}
		members = append(members, "「"+name+"」")
	}
	if len(members) > 0 {
		parts = append(parts, "成员 "+strings.Join(members, "、"))
	}
	return strings.Join(parts, "，")
}

func (f facts) artifactsLine(stageID string) string {
	titles := f.artifactTitles(stageID)
	if len(titles) == 0 {
		return "暂无登记的产物"
	}
	return strings.Join(titles, "、") + "（只有标题，助手不读文档正文）"
}

func (f facts) gateLine(stageID string) string {
	gate, ok := f.chain.gateFor(stageID)
	if !ok {
		return "无人工门禁，自动通过"
	}
	return fmt.Sprintf("「%s」(id=%s)，状态：%s；确认人 %s",
		gate.Title, gate.ID, f.gateState(gate.ID), f.directory.label(gate.Handler))
}

func (f facts) tasksLine(stageID string) string {
	tasks := f.tasks[stageID]
	if len(tasks) == 0 {
		return "这个阶段还没有派发子任务"
	}
	lines := make([]string, 0, len(tasks))
	for _, task := range tasks {
		lines = append(lines, fmt.Sprintf("「%s」（状态：%s，执行者 %s）", task.title, task.status, task.target))
	}
	return strings.Join(lines, "、")
}

// stageState says where a stage stands without inventing a run status: the
// page's own rule is that a finished run is not a finished stage.
func (f facts) stageState(stageID string) string {
	switch {
	case stageID == f.currentStageID:
		return "当前阶段"
	case contains(f.markers.acceptedSteps, stageID):
		return "已验收"
	default:
		if gate, ok := f.chain.gateFor(stageID); ok && contains(f.markers.approvedGates, gate.ID) {
			return "门禁已通过"
		}
		return "未到"
	}
}

// gateState says how far a gate stands, by the page's own rule
// (packages/custom-requirements/collab/projection.ts): a gate waits for a
// person only once the flow has reached the stage it confirms, and only an
// approval completes it. A gate the flow has not reached yet must never read
// as waiting for a person.
func (f facts) gateState(gateID string) string {
	if contains(f.markers.approvedGates, gateID) {
		return "已通过"
	}
	after := f.chain.GateAfter[gateID]
	for _, rework := range f.markers.returns {
		if rework.open && rework.to == after && contains(f.chain.GateUnlocks[gateID], rework.from) {
			return "已退回，待上游重做"
		}
	}
	if f.gateReached(gateID) {
		return "待确认"
	}
	return "未到"
}

// gateReached is the page's reach rule: the stage the gate confirms and the
// stage the requirement stands in must both be on the chain, and the confirmed
// stage must stand no later than the current one.
func (f facts) gateReached(gateID string) bool {
	after, ok := f.chain.stageOrder(f.chain.GateAfter[gateID])
	if !ok {
		return false
	}
	current, ok := f.chain.stageOrder(f.currentStageID)
	return ok && after <= current
}

func (f facts) artifactTitles(stageID string) []string {
	var titles []string
	for _, registered := range f.markers.artifacts {
		if registered.step == stageID {
			titles = append(titles, registered.title)
		}
	}
	return titles
}

func (f facts) writeDirectory(b *strings.Builder) {
	for _, id := range sortedKeys(f.directory.members) {
		fmt.Fprintf(b, "- 人员 member:%s「%s」\n", id, f.directory.members[id])
	}
	for _, id := range sortedKeys(f.directory.agents) {
		fmt.Fprintf(b, "- 智能体 agent:%s「%s」\n", id, f.directory.agents[id])
	}
	for _, id := range sortedKeys(f.directory.squads) {
		fmt.Fprintf(b, "- 小队 squad:%s「%s」\n", id, f.directory.squads[id])
	}
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// sortedKeys keeps the directory listing stable between two identical
// requests, so a prompt does not change shape because a map iterated
// differently.
func sortedKeys(names map[string]string) []string {
	keys := make([]string, 0, len(names))
	for key := range names {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
