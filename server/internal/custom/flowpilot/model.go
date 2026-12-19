// Package flowpilot owns the v1.1 human-agent pipeline's guardrails:
// Milestone batch readiness, the Code Review → In Progress self-heal return
// count and circuit breaker, QA acceptance-pack parsing, and the label/status
// wakeup rules the pipeline needs.
package flowpilot

import (
	"encoding/json"
	"regexp"
	"strings"
)

// Labels the v1.1 proposal drives branches with. Label names are workspace
// labels created by the pipeline setup; Milestone labels carry the prefix.
const (
	LabelNeedsUI          = "needs-ui"
	LabelNeedsDBMigration = "needs-db-migration"
	LabelBizApproved      = "biz-approved"
	LabelNeedHumanHelp    = "need-human-help"
	MilestoneLabelPrefix  = "milestone:"
)

// Status keys of the v1.1 eight-column workflow.
const (
	StatusBacklog        = "backlog"
	StatusDesignSpec     = "design_spec"
	StatusReady          = "ready"
	StatusInProgress     = "in_progress"
	StatusCodeReview     = "code_review"
	StatusBizAudit       = "biz_audit"
	StatusReadyToRelease = "ready_to_release"
	StatusReleased       = "released"
)

// ReturnLimit is the maximum number of Code Review → In Progress returns
// before a task trips the circuit breaker and needs a human.
const ReturnLimit = 3

// Wakeup rule keys.
const (
	WakeupKeyQA         = "qa-review"
	WakeupKeyUED        = "ued-design"
	WakeupKeyIntegrator = "integrator-approve"
)

// Label is a workspace issue label as the guardrail reads it.
type Label struct {
	ID   string
	Name string
}

// HasLabel reports whether the issue carries the named label (case-insensitive).
func HasLabel(labels []Label, name string) bool {
	want := strings.TrimSpace(name)
	if want == "" {
		return false
	}
	for _, label := range labels {
		if strings.EqualFold(strings.TrimSpace(label.Name), want) {
			return true
		}
	}
	return false
}

// MilestoneOf reads the Milestone name from an issue's `milestone:<name>` label.
func MilestoneOf(labels []Label) (string, bool) {
	for _, label := range labels {
		name := strings.TrimSpace(label.Name)
		if len(name) < len(MilestoneLabelPrefix) {
			continue
		}
		if !strings.EqualFold(name[:len(MilestoneLabelPrefix)], MilestoneLabelPrefix) {
			continue
		}
		suffix := strings.TrimSpace(name[len(MilestoneLabelPrefix):])
		if suffix != "" {
			return suffix, true
		}
	}
	return "", false
}

// IsV11Workflow reports whether a workflow's status keys belong to the v1.1
// eight-column pipeline, independent of the workflow's display name.
func IsV11Workflow(statusKeys []string) bool {
	have := make(map[string]bool, len(statusKeys))
	for _, key := range statusKeys {
		have[strings.TrimSpace(key)] = true
	}
	return have[StatusCodeReview] && have[StatusBizAudit] && have[StatusReadyToRelease]
}

// Condition is the platform wakeup condition, matching service.WakeupCondition.
type Condition struct {
	Type    string `json:"type"`
	Field   string `json:"field,omitempty"`
	Value   string `json:"value,omitempty"`
	LabelID string `json:"label_id,omitempty"`
}

// Transition is one recorded status change.
type Transition struct {
	From string
	To   string
}

// Activity is the slice of an activity_log row needed to count status changes.
type Activity struct {
	Action  string
	Details []byte
}

// TransitionsFromActivities extracts status_changed rows' from/to transitions.
func TransitionsFromActivities(rows []Activity) []Transition {
	transitions := make([]Transition, 0, len(rows))
	for _, row := range rows {
		if row.Action != "status_changed" || len(row.Details) == 0 {
			continue
		}
		var details struct {
			From string `json:"from"`
			To   string `json:"to"`
		}
		if err := json.Unmarshal(row.Details, &details); err != nil {
			continue
		}
		if details.From == "" || details.To == "" {
			continue
		}
		transitions = append(transitions, Transition{From: details.From, To: details.To})
	}
	return transitions
}

// CountReturns counts Code Review → In Progress returns.
func CountReturns(transitions []Transition) int {
	count := 0
	for _, transition := range transitions {
		if transition.From == StatusCodeReview && transition.To == StatusInProgress {
			count++
		}
	}
	return count
}

// Breaker is the circuit breaker state exposed to the UI.
type Breaker struct {
	Returns   int  `json:"returns"`
	Limit     int  `json:"limit"`
	Remaining int  `json:"remaining"`
	Tripped   bool `json:"tripped"`
}

// BreakerOf reports the breaker state for a return count.
func BreakerOf(returns int) Breaker {
	if returns < 0 {
		returns = 0
	}
	remaining := ReturnLimit - returns
	if remaining < 0 {
		remaining = 0
	}
	return Breaker{
		Returns:   returns,
		Limit:     ReturnLimit,
		Remaining: remaining,
		Tripped:   returns >= ReturnLimit,
	}
}

// ReturnOutcome is the result of evaluating one status transition.
type ReturnOutcome struct {
	Returns    int  `json:"returns"`
	Limit      int  `json:"limit"`
	Tripped    bool `json:"tripped"`
	TrippedNow bool `json:"tripped_now"`
}

// EvaluateTransition counts the current transition when it returns from Code
// Review to In Progress and reports whether the breaker has tripped, either
// on this transition (TrippedNow) or already.
func EvaluateTransition(prevStatus, nextStatus string, priorReturns int) ReturnOutcome {
	if priorReturns < 0 {
		priorReturns = 0
	}
	returned := prevStatus == StatusCodeReview && nextStatus == StatusInProgress
	returns := priorReturns
	if returned {
		returns++
	}
	return ReturnOutcome{
		Returns:    returns,
		Limit:      ReturnLimit,
		Tripped:    returns >= ReturnLimit,
		TrippedNow: returned && returns == ReturnLimit,
	}
}

// BatchIssue is one issue sharing a Milestone label.
type BatchIssue struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Title      string `json:"title"`
	Status     string `json:"status"`
}

// BatchReadiness is the Milestone batch verdict. State is "waiting" while any
// issue has not reached Ready to Release, "ready" once all issues are at
// Ready to Release (or closed), and "released" once every issue is Released.
type BatchReadiness struct {
	Milestone string       `json:"milestone"`
	Total     int          `json:"total"`
	Ready     int          `json:"ready"`
	Released  int          `json:"released"`
	State     string       `json:"state"`
	Waiting   []BatchIssue `json:"waiting"`
}

// EvaluateBatch decides whether every issue of a Milestone has reached the
// release pool. Ready to Release and Released count as ready; done/cancelled
// issues do not hold a batch; anything else waits.
func EvaluateBatch(milestone string, issues []BatchIssue) BatchReadiness {
	result := BatchReadiness{
		Milestone: milestone,
		Total:     len(issues),
		Waiting:   []BatchIssue{},
		State:     "waiting",
	}
	allSettled := len(issues) > 0
	allReleased := len(issues) > 0
	for _, issue := range issues {
		switch issue.Status {
		case StatusReadyToRelease:
			result.Ready++
			allReleased = false
		case StatusReleased:
			result.Ready++
			result.Released++
		case "done", "cancelled":
			allReleased = false
		default:
			allSettled = false
			allReleased = false
			result.Waiting = append(result.Waiting, issue)
		}
	}
	switch {
	case allReleased:
		result.State = "released"
	case allSettled:
		result.State = "ready"
	}
	return result
}

// Comment is the slice of a comment acceptance-pack parsing needs.
type Comment struct {
	ID      string
	Content string
}

// EvidenceItem is one verification evidence checklist line.
type EvidenceItem struct {
	Text    string `json:"text"`
	Checked bool   `json:"checked"`
}

// AcceptancePack is the QA business acceptance package parsed from a comment.
type AcceptancePack struct {
	Found       bool           `json:"found"`
	Complete    bool           `json:"complete"`
	CommentID   string         `json:"comment_id,omitempty"`
	Requirement string         `json:"requirement,omitempty"`
	Branch      string         `json:"branch,omitempty"`
	PreviewURL  string         `json:"preview_url,omitempty"`
	Summary     string         `json:"summary,omitempty"`
	Evidence    []EvidenceItem `json:"evidence"`
	Guide       string         `json:"guide,omitempty"`
}

var (
	acceptanceHeading = regexp.MustCompile(`(?m)^#{1,6}\s*.*业务验收包`)
	fieldLine         = regexp.MustCompile(`^\s*[-*]\s*\*\*([^*]+)\*\*\s*[：:]\s*(.*)$`)
	evidenceLine      = regexp.MustCompile(`^\s*[-*]\s*\[([ xX])\]\s*(.*)$`)
	markdownLink      = regexp.MustCompile(`^\[([^\]]*)\]\(([^)\s]+)\)$`)
)

// ParseAcceptancePack returns the newest comment carrying the QA acceptance
// package template, or nil when none exists.
func ParseAcceptancePack(comments []Comment) *AcceptancePack {
	for index := len(comments) - 1; index >= 0; index-- {
		if pack := parseAcceptancePackComment(comments[index]); pack != nil {
			return pack
		}
	}
	return nil
}

func parseAcceptancePackComment(comment Comment) *AcceptancePack {
	content := strings.ReplaceAll(comment.Content, "\r\n", "\n")
	if !acceptanceHeading.MatchString(content) {
		return nil
	}
	pack := &AcceptancePack{
		Found:     true,
		CommentID: comment.ID,
		Evidence:  []EvidenceItem{},
	}
	inEvidence := false
	for _, raw := range strings.Split(content, "\n") {
		line := strings.TrimRight(raw, "\r")
		if evidenceLine.MatchString(line) {
			if match := evidenceLine.FindStringSubmatch(line); match != nil && inEvidence {
				pack.Evidence = append(pack.Evidence, EvidenceItem{
					Text:    cleanValue(match[2]),
					Checked: strings.EqualFold(match[1], "x"),
				})
			}
			continue
		}
		match := fieldLine.FindStringSubmatch(line)
		if match == nil {
			continue
		}
		key := strings.TrimSpace(match[1])
		value := cleanValue(match[2])
		switch key {
		case "关联需求":
			pack.Requirement = value
			inEvidence = false
		case "测试分支":
			pack.Branch = value
			inEvidence = false
		case "预览地址":
			pack.PreviewURL = value
			inEvidence = false
		case "变更摘要":
			pack.Summary = value
			inEvidence = false
		case "验证证据":
			inEvidence = true
		case "操作指引":
			pack.Guide = value
			inEvidence = false
		}
	}
	pack.Complete = pack.Requirement != "" &&
		pack.Branch != "" &&
		pack.PreviewURL != "" &&
		pack.Summary != "" &&
		len(pack.Evidence) > 0
	return pack
}

func cleanValue(raw string) string {
	value := strings.TrimSpace(raw)
	if link := markdownLink.FindStringSubmatch(value); link != nil {
		value = strings.TrimSpace(link[2])
	}
	value = strings.TrimSpace(strings.Trim(value, "`"))
	value = strings.TrimSpace(strings.Trim(value, "<>"))
	return value
}

// WakeupSpec is one wakeup rule the pipeline ensures on an issue.
type WakeupSpec struct {
	Key           string
	AgentName     string
	Purpose       string
	RequiredLabel string
	Instruction   string
	Condition     Condition
}

// ExistingRule is one wakeup row already present on the issue.
type ExistingRule struct {
	AgentID   string
	Mode      string
	Enabled   bool
	Condition json.RawMessage
}

// WakeupState is the per-rule status shown to a person or returned to sync.
type WakeupState struct {
	Key     string `json:"key"`
	Agent   string `json:"agent"`
	Purpose string `json:"purpose"`
	Status  string `json:"status"`
}

// WakeupPlan is the result of reconciling desired wakeup rules.
type WakeupPlan struct {
	States []WakeupState
	Create []WakeupSpec
}

const (
	qaInstruction         = "你是 QA Agent。Issue 进入了 Code Review：基于特性分支 Diff 部署预览环境、跑通 E2E 回归，并在评论区贴出标准业务验收包（关联需求、测试分支、预览地址、变更摘要、验证证据与操作指引）。完成后不要自行推进 Issue 状态，由 CodeReviewer 推进到 Biz Audit。"
	uedInstruction        = "你是 UED Agent。Issue 挂载了 needs-ui 标签：若 Issue 处于 Design / Spec 阶段，补充原型、交互与视觉规范并写入评论区，完成后通知 TechLead 继续完善 Tech Spec；不要自行推进 Issue 状态。"
	integratorInstruction = "你是 Integrator Agent。Issue 挂载了 biz-approved 标签：确认 Issue 已通过业务审核后，自动创建指向 release/<milestone> 的 PR 并合并到集成分支，删除远端特性分支并记录 PR 链接与合并结果；同一 Milestone 下所有任务均进入 Ready to Release 后，再发起合入 main 的汇总 PR。"
)

// DesiredWakeups lists the rules the pipeline wants on an issue. Label rules
// stay absent when the workspace does not have the label yet.
func DesiredWakeups(labelIDs map[string]string) []WakeupSpec {
	needsUI := strings.TrimSpace(labelIDs[LabelNeedsUI])
	bizApproved := strings.TrimSpace(labelIDs[LabelBizApproved])
	specs := []WakeupSpec{
		{
			Key:         WakeupKeyQA,
			AgentName:   "QA",
			Purpose:     "进入 Code Review 时唤醒 QA 输出业务验收包",
			Instruction: qaInstruction,
			Condition:   Condition{Type: "issue_field", Field: "status", Value: StatusCodeReview},
		},
		{
			Key:           WakeupKeyUED,
			AgentName:     "UED",
			Purpose:       "挂载 needs-ui 时唤醒 UED 补充原型与交互规范",
			RequiredLabel: LabelNeedsUI,
			Instruction:   uedInstruction,
		},
		{
			Key:           WakeupKeyIntegrator,
			AgentName:     "Integrator",
			Purpose:       "挂载 biz-approved 时唤醒 Integrator 自动建 PR 并合入集成分支",
			RequiredLabel: LabelBizApproved,
			Instruction:   integratorInstruction,
		},
	}
	if needsUI != "" {
		specs[1].Condition = Condition{Type: "issue_field", Field: "label", LabelID: needsUI}
	}
	if bizApproved != "" {
		specs[2].Condition = Condition{Type: "issue_field", Field: "label", LabelID: bizApproved}
	}
	return specs
}

// PlanWakeups matches desired rules against existing continuous, enabled rules
// so re-running only creates what is missing.
func PlanWakeups(agentIDs map[string]string, existing []ExistingRule, specs []WakeupSpec) WakeupPlan {
	plan := WakeupPlan{
		States: make([]WakeupState, 0, len(specs)),
		Create: []WakeupSpec{},
	}
	for _, spec := range specs {
		state := WakeupState{Key: spec.Key, Agent: spec.AgentName, Purpose: spec.Purpose}
		if spec.RequiredLabel != "" && spec.Condition.Type == "" {
			state.Status = "label_missing"
			plan.States = append(plan.States, state)
			continue
		}
		agentID := strings.ToLower(strings.TrimSpace(agentIDs[strings.ToLower(strings.TrimSpace(spec.AgentName))]))
		if agentID == "" {
			state.Status = "agent_missing"
			plan.States = append(plan.States, state)
			continue
		}
		wantCondition := normalizedCondition(spec.Condition)
		found := false
		for _, rule := range existing {
			if !rule.Enabled || strings.ToLower(strings.TrimSpace(rule.Mode)) != "continuous" {
				continue
			}
			if strings.ToLower(strings.TrimSpace(rule.AgentID)) != agentID {
				continue
			}
			if normalizedRawCondition(rule.Condition) != wantCondition {
				continue
			}
			found = true
			break
		}
		if found {
			state.Status = "active"
		} else {
			state.Status = "missing"
			plan.Create = append(plan.Create, spec)
		}
		plan.States = append(plan.States, state)
	}
	return plan
}

func normalizedCondition(condition Condition) string {
	encoded, _ := json.Marshal(condition)
	return string(encoded)
}

func normalizedRawCondition(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var condition Condition
	if err := json.Unmarshal(raw, &condition); err != nil {
		return ""
	}
	return normalizedCondition(condition)
}

func labelIDMap(labels []Label) map[string]string {
	ids := make(map[string]string, len(labels))
	for _, label := range labels {
		name := strings.ToLower(strings.TrimSpace(label.Name))
		if name != "" && strings.TrimSpace(label.ID) != "" {
			ids[name] = label.ID
		}
	}
	return ids
}

// LabelFlags is the flag view of an issue's pipeline labels.
type LabelFlags struct {
	NeedsUI          bool   `json:"needs_ui"`
	NeedsDBMigration bool   `json:"needs_db_migration"`
	BizApproved      bool   `json:"biz_approved"`
	NeedHumanHelp    bool   `json:"need_human_help"`
	Milestone        string `json:"milestone,omitempty"`
}

// SnapshotInput is everything the issue panel and sync endpoint read.
type SnapshotInput struct {
	Active          bool
	IssueID         string
	Status          string
	IssueLabels     []Label
	WorkspaceLabels []Label
	BatchIssues     []BatchIssue
	Transitions     []Transition
	Comments        []Comment
	AgentIDs        map[string]string
	ExistingRules   []ExistingRule
}

// Snapshot is the pipeline guardrail state shown on an issue.
type Snapshot struct {
	Active         bool            `json:"active"`
	IssueID        string          `json:"issue_id"`
	Status         string          `json:"status"`
	Labels         LabelFlags      `json:"labels"`
	Breaker        Breaker         `json:"breaker"`
	AcceptancePack *AcceptancePack `json:"acceptance_pack"`
	Batch          *BatchReadiness `json:"batch"`
	Wakeups        []WakeupState   `json:"wakeups"`
}

// BuildSnapshot computes the issue's label flags, return breaker, acceptance
// pack, Milestone batch verdict and wakeup rule states, plus the wakeup plan
// a sync should apply.
func BuildSnapshot(in SnapshotInput) (Snapshot, WakeupPlan) {
	flags := LabelFlags{
		NeedsUI:          HasLabel(in.IssueLabels, LabelNeedsUI),
		NeedsDBMigration: HasLabel(in.IssueLabels, LabelNeedsDBMigration),
		BizApproved:      HasLabel(in.IssueLabels, LabelBizApproved),
		NeedHumanHelp:    HasLabel(in.IssueLabels, LabelNeedHumanHelp),
	}
	milestone, hasMilestone := MilestoneOf(in.IssueLabels)
	if hasMilestone {
		flags.Milestone = milestone
	}
	snapshot := Snapshot{
		Active:         in.Active,
		IssueID:        in.IssueID,
		Status:         in.Status,
		Labels:         flags,
		Breaker:        BreakerOf(CountReturns(in.Transitions)),
		AcceptancePack: ParseAcceptancePack(in.Comments),
		Wakeups:        []WakeupState{},
	}
	if hasMilestone && len(in.BatchIssues) > 0 {
		batch := EvaluateBatch(milestone, in.BatchIssues)
		snapshot.Batch = &batch
	}
	plan := PlanWakeups(in.AgentIDs, in.ExistingRules, DesiredWakeups(labelIDMap(in.WorkspaceLabels)))
	snapshot.Wakeups = plan.States
	return snapshot, plan
}

// TransitionInput is what a status write needs to evaluate the breaker and
// missing wakeup rules.
type TransitionInput struct {
	IssueID          string
	PrevStatus       string
	Status           string
	IssueLabels      []Label
	WorkspaceLabels  []Label
	PriorTransitions []Transition
	AgentIDs         map[string]string
	ExistingRules    []ExistingRule
}

// TransitionPlan is the side-effect decision after an issue write.
type TransitionPlan struct {
	Outcome             ReturnOutcome
	AttachNeedHumanHelp bool
	WakeupPlan          WakeupPlan
	Wakeups             []WakeupSpec
}

// PlanAfterStatusChange evaluates the current transition against prior
// activity and plans the circuit-breaker label and missing wakeup rules.
func PlanAfterStatusChange(in TransitionInput) TransitionPlan {
	outcome := EvaluateTransition(in.PrevStatus, in.Status, CountReturns(in.PriorTransitions))
	plan := TransitionPlan{Outcome: outcome}
	if outcome.TrippedNow && !HasLabel(in.IssueLabels, LabelNeedHumanHelp) {
		plan.AttachNeedHumanHelp = true
	}
	wakeupPlan := PlanWakeups(in.AgentIDs, in.ExistingRules, DesiredWakeups(labelIDMap(in.WorkspaceLabels)))
	plan.WakeupPlan = wakeupPlan
	plan.Wakeups = wakeupPlan.Create
	return plan
}
