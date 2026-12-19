package flowpilot

import (
	"encoding/json"
	"testing"
)

func TestMilestoneAndLabelHelpers(t *testing.T) {
	labels := []Label{
		{ID: "l1", Name: LabelNeedsUI},
		{ID: "l2", Name: "Milestone:Sprint-1"},
	}
	if !HasLabel(labels, LabelNeedsUI) || HasLabel(labels, LabelBizApproved) {
		t.Fatalf("HasLabel mismatch: %+v", labels)
	}
	milestone, ok := MilestoneOf(labels)
	if !ok || milestone != "Sprint-1" {
		t.Fatalf("MilestoneOf = %q, %v", milestone, ok)
	}
	if _, ok := MilestoneOf([]Label{{Name: "milestone:"}}); ok {
		t.Fatal("empty milestone name must not match")
	}
}

func TestIsV11Workflow(t *testing.T) {
	if !IsV11Workflow([]string{"backlog", "code_review", "biz_audit", "ready_to_release"}) {
		t.Fatal("v1.1 status keys must be recognised")
	}
	if IsV11Workflow([]string{"station_1", "stage_1", "done"}) {
		t.Fatal("legacy keys must not look like v1.1")
	}
}

func TestCountReturnsAndBreakerTrip(t *testing.T) {
	transitions := []Transition{
		{From: StatusInProgress, To: StatusCodeReview},
		{From: StatusCodeReview, To: StatusInProgress},
		{From: StatusInProgress, To: StatusCodeReview},
		{From: StatusCodeReview, To: StatusInProgress},
	}
	if got := CountReturns(transitions); got != 2 {
		t.Fatalf("CountReturns = %d, want 2", got)
	}
	if breaker := BreakerOf(2); breaker.Tripped || breaker.Remaining != 1 {
		t.Fatalf("breaker(2) = %+v", breaker)
	}
	// A third return trips the breaker exactly on this transition.
	outcome := EvaluateTransition(StatusCodeReview, StatusInProgress, 2)
	if !outcome.Tripped || !outcome.TrippedNow || outcome.Returns != 3 {
		t.Fatalf("third return outcome = %+v", outcome)
	}
	// A later return stays tripped but is not "tripped now" again.
	later := EvaluateTransition(StatusCodeReview, StatusInProgress, 3)
	if !later.Tripped || later.TrippedNow || later.Returns != 4 {
		t.Fatalf("later return outcome = %+v", later)
	}
	// Non-return transitions leave the count alone.
	if outcome := EvaluateTransition(StatusInProgress, StatusCodeReview, 1); outcome.Returns != 1 || outcome.TrippedNow {
		t.Fatalf("forward transition outcome = %+v", outcome)
	}
}

func TestTransitionsFromActivities(t *testing.T) {
	rows := []Activity{
		{Action: "status_changed", Details: []byte(`{"from":"code_review","to":"in_progress"}`)},
		{Action: "created", Details: []byte(`{}`)},
		{Action: "status_changed", Details: []byte(`{"from":"in_progress","to":"code_review"}`)},
		{Action: "status_changed", Details: []byte(`not-json`)},
	}
	transitions := TransitionsFromActivities(rows)
	if len(transitions) != 2 {
		t.Fatalf("transitions = %+v", transitions)
	}
	if CountReturns(transitions) != 1 {
		t.Fatalf("return count = %d, want 1", CountReturns(transitions))
	}
}

func TestEvaluateBatch(t *testing.T) {
	waiting := EvaluateBatch("sprint-1", []BatchIssue{
		{ID: "a", Identifier: "MUL-1", Status: StatusReadyToRelease},
		{ID: "b", Identifier: "MUL-2", Status: StatusBizAudit},
	})
	if waiting.State != "waiting" || waiting.Total != 2 || waiting.Ready != 1 || len(waiting.Waiting) != 1 {
		t.Fatalf("waiting batch = %+v", waiting)
	}
	if waiting.Waiting[0].ID != "b" {
		t.Fatalf("waiting issue = %+v", waiting.Waiting[0])
	}

	ready := EvaluateBatch("sprint-1", []BatchIssue{
		{ID: "a", Status: StatusReadyToRelease},
		{ID: "b", Status: StatusReleased},
		{ID: "c", Status: "done"},
	})
	if ready.State != "ready" || ready.Ready != 2 || ready.Released != 1 || len(ready.Waiting) != 0 {
		t.Fatalf("ready batch = %+v", ready)
	}

	released := EvaluateBatch("sprint-1", []BatchIssue{
		{ID: "a", Status: StatusReleased},
		{ID: "b", Status: StatusReleased},
	})
	if released.State != "released" || released.Released != 2 {
		t.Fatalf("released batch = %+v", released)
	}

	empty := EvaluateBatch("sprint-1", nil)
	if empty.State != "waiting" || empty.Total != 0 {
		t.Fatalf("empty batch = %+v", empty)
	}
}

func TestParseAcceptancePack(t *testing.T) {
	first := Comment{ID: "c1", Content: "### 📦 业务验收包 (Ready for Biz Audit)\n- **关联需求**: `REQ-001`"}
	complete := Comment{
		ID: "c2",
		Content: "### 📦 业务验收包 (Ready for Biz Audit)\n" +
			"- **关联需求**: `REQ-014`\n" +
			"- **测试分支**: `feat/issue-104`\n" +
			"- **预览地址**: [https://internal.dev](https://internal.dev)\n" +
			"- **变更摘要**: 新增液压支架压力阈值校验逻辑，超限时触发前端红色告警弹窗。\n" +
			"- **验证证据**:\n" +
			"  - [x] 自动化测试：14/14 通过 (覆盖率 92%)\n" +
			"  - [ ] 核心界面截图：`alarm.png`\n" +
			"- **操作指引**: 确认业务效果无误后，请添加 `biz-approved` 标签。",
	}
	pack := ParseAcceptancePack([]Comment{first, complete})
	if pack == nil || !pack.Found || pack.CommentID != "c2" {
		t.Fatalf("pack = %+v", pack)
	}
	if !pack.Complete {
		t.Fatalf("complete pack rejected: %+v", pack)
	}
	if pack.Requirement != "REQ-014" || pack.Branch != "feat/issue-104" || pack.PreviewURL != "https://internal.dev" {
		t.Fatalf("pack fields = %+v", pack)
	}
	if len(pack.Evidence) != 2 || !pack.Evidence[0].Checked || pack.Evidence[1].Checked {
		t.Fatalf("evidence = %+v", pack.Evidence)
	}
	if pack.Guide == "" {
		t.Fatal("guide missing")
	}

	incomplete := ParseAcceptancePack([]Comment{first})
	if incomplete == nil || incomplete.Complete {
		t.Fatalf("incomplete pack = %+v", incomplete)
	}
	if ParseAcceptancePack([]Comment{{ID: "c3", Content: "普通评论"}}) != nil {
		t.Fatal("non-pack comment must not parse")
	}
}

func TestPlanWakeups(t *testing.T) {
	labels := []Label{
		{ID: "label-ui", Name: LabelNeedsUI},
		{ID: "label-biz", Name: LabelBizApproved},
	}
	labelIDs := labelIDMap(labels)
	specs := DesiredWakeups(labelIDs)
	if len(specs) != 3 {
		t.Fatalf("specs = %+v", specs)
	}
	agentIDs := map[string]string{"qa": "agent-qa", "ued": "agent-ued", "integrator": "agent-integrator"}

	plan := PlanWakeups(agentIDs, nil, specs)
	if len(plan.Create) != 3 || len(plan.States) != 3 {
		t.Fatalf("empty existing plan = %+v", plan)
	}
	for _, state := range plan.States {
		if state.Status != "missing" {
			t.Fatalf("state = %+v", state)
		}
	}

	existing := make([]ExistingRule, 0, 3)
	for index, spec := range specs {
		condition, _ := json.Marshal(spec.Condition)
		existing = append(existing, ExistingRule{
			AgentID:   agentIDs[spec.AgentName[:0]+lowerName(spec.AgentName)],
			Mode:      "continuous",
			Enabled:   true,
			Condition: condition,
		})
		_ = index
	}
	second := PlanWakeups(agentIDs, existing, specs)
	if len(second.Create) != 0 {
		t.Fatalf("second plan creates = %+v", second)
	}
	for _, state := range second.States {
		if state.Status != "active" {
			t.Fatalf("state = %+v", state)
		}
	}

	// Disabled or once rules do not satisfy a continuous desired rule.
	stale := make([]ExistingRule, 0, 3)
	for _, rule := range existing {
		rule.Enabled = false
		stale = append(stale, rule)
	}
	if plan := PlanWakeups(agentIDs, stale, specs); len(plan.Create) != 3 {
		t.Fatalf("disabled rules must not count: %+v", plan)
	}

	// Missing label and missing agent surface as distinct states.
	noLabel := DesiredWakeups(map[string]string{})
	plan = PlanWakeups(agentIDs, nil, noLabel)
	if plan.States[1].Status != "label_missing" || plan.States[2].Status != "label_missing" {
		t.Fatalf("label_missing states = %+v", plan.States)
	}
	plan = PlanWakeups(nil, nil, specs)
	if plan.States[0].Status != "agent_missing" || len(plan.Create) != 0 {
		t.Fatalf("agent_missing plan = %+v", plan)
	}
}

func lowerName(name string) string {
	out := []byte(name)
	for index, char := range out {
		if char >= 'A' && char <= 'Z' {
			out[index] = char + ('a' - 'A')
		}
	}
	return string(out)
}

func TestBuildSnapshotAndPlanAfterStatusChange(t *testing.T) {
	labels := []Label{
		{ID: "label-ui", Name: LabelNeedsUI},
		{ID: "label-biz", Name: LabelBizApproved},
		{ID: "label-human", Name: LabelNeedHumanHelp},
		{ID: "label-ms", Name: "milestone:sprint-1"},
	}
	issueLabels := []Label{
		{ID: "label-ms", Name: "milestone:sprint-1"},
		{ID: "label-biz", Name: LabelBizApproved},
	}
	comments := []Comment{{
		ID: "c1",
		Content: "### 📦 业务验收包 (Ready for Biz Audit)\n" +
			"- **关联需求**: `REQ-014`\n" +
			"- **测试分支**: `feat/issue-104`\n" +
			"- **预览地址**: https://internal.dev\n" +
			"- **变更摘要**: 压力阈值校验\n" +
			"- **验证证据**:\n" +
			"  - [x] 单元测试通过\n",
	}}
	snapshot, plan := BuildSnapshot(SnapshotInput{
		Active:          true,
		IssueID:         "issue-1",
		Status:          StatusBizAudit,
		IssueLabels:     issueLabels,
		WorkspaceLabels: labels,
		BatchIssues: []BatchIssue{
			{ID: "issue-1", Identifier: "MUL-1", Status: StatusReadyToRelease},
			{ID: "issue-2", Identifier: "MUL-2", Status: StatusInProgress},
		},
		Transitions: []Transition{
			{From: StatusCodeReview, To: StatusInProgress},
			{From: StatusInProgress, To: StatusCodeReview},
			{From: StatusCodeReview, To: StatusInProgress},
		},
		Comments:      comments,
		AgentIDs:      map[string]string{"qa": "qa-id", "ued": "ued-id", "integrator": "integrator-id"},
		ExistingRules: nil,
	})
	if !snapshot.Active || !snapshot.Labels.BizApproved || snapshot.Labels.NeedsUI {
		t.Fatalf("label flags = %+v", snapshot.Labels)
	}
	if snapshot.Labels.Milestone != "sprint-1" {
		t.Fatalf("milestone = %q", snapshot.Labels.Milestone)
	}
	if snapshot.Breaker.Tripped || snapshot.Breaker.Returns != 2 || snapshot.Breaker.Limit != 3 {
		t.Fatalf("breaker = %+v", snapshot.Breaker)
	}
	if snapshot.AcceptancePack == nil || !snapshot.AcceptancePack.Complete {
		t.Fatalf("pack = %+v", snapshot.AcceptancePack)
	}
	if snapshot.Batch == nil || snapshot.Batch.State != "waiting" || len(snapshot.Batch.Waiting) != 1 {
		t.Fatalf("batch = %+v", snapshot.Batch)
	}
	if len(plan.Create) != 3 || len(snapshot.Wakeups) != 3 {
		t.Fatalf("wakeup plan = %+v", plan)
	}

	// Third Code Review → In Progress return trips and plans the label once.
	prior := []Transition{
		{From: StatusCodeReview, To: StatusInProgress},
		{From: StatusCodeReview, To: StatusInProgress},
	}
	tripped := PlanAfterStatusChange(TransitionInput{
		IssueID:          "issue-1",
		PrevStatus:       StatusCodeReview,
		Status:           StatusInProgress,
		IssueLabels:      []Label{{Name: LabelNeedsUI}},
		WorkspaceLabels:  labels,
		PriorTransitions: prior,
		AgentIDs:         map[string]string{"qa": "qa-id", "ued": "ued-id", "integrator": "integrator-id"},
	})
	if !tripped.Outcome.TrippedNow || tripped.Outcome.Returns != 3 || !tripped.AttachNeedHumanHelp {
		t.Fatalf("tripped plan = %+v", tripped)
	}
	already := PlanAfterStatusChange(TransitionInput{
		IssueID:          "issue-1",
		PrevStatus:       StatusCodeReview,
		Status:           StatusInProgress,
		IssueLabels:      []Label{{Name: LabelNeedsUI}, {Name: LabelNeedHumanHelp}},
		WorkspaceLabels:  labels,
		PriorTransitions: prior,
		AgentIDs:         map[string]string{"qa": "qa-id", "ued": "ued-id", "integrator": "integrator-id"},
	})
	if already.AttachNeedHumanHelp {
		t.Fatalf("already labelled plan = %+v", already)
	}
}
