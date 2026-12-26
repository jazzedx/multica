package pipelineconsole

import (
	"testing"
	"time"
)

func TestBuildRunStatusFromNativeFacts(t *testing.T) {
	now := time.Date(2026, 12, 23, 8, 0, 0, 0, time.UTC)
	statuses := []rawStatus{
		{Key: "todo", Name: "待办", Category: "unstarted"},
		{Key: "flow_dev", Name: "开发中", Category: "started"},
		{Key: "done", Name: "已完成", Category: "done"},
	}
	step := func(key, handlerType string) rawStep {
		s := rawStep{StatusKey: key}
		s.Handler.Type = handlerType
		return s
	}
	workflows := []rawWorkflow{{
		ID:        "wf-1",
		Name:      "线性研发流水线",
		IsDefault: true,
		Steps: []rawStep{
			step("todo", "agent"),
			step("flow_dev", "agent"),
			step("done", "none"),
		},
	}}
	projects := []rawProject{{ID: "p-1", Title: "线性研发流水线", WorkflowID: "wf-1"}}

	issue := func(id, parent, status string) rawIssue {
		return rawIssue{
			ID: id, Number: int32(len(id)), Title: id, Status: status,
			ParentIssueID: parent, ProjectID: "p-1",
			CreatedAt: now.Add(-time.Hour), UpdatedAt: now.Add(-time.Minute),
		}
	}
	task := func(issueID, status string, attempt int32) rawTask {
		completed := now.Add(-2 * time.Minute)
		return rawTask{
			ID: "task-" + issueID + "-" + status, IssueID: issueID, Status: status,
			Attempt: attempt, MaxAttempts: 3, CreatedAt: now.Add(-5 * time.Minute), CompletedAt: &completed,
		}
	}

	data := rawData{
		WorkspacePrefix: "MUL",
		Statuses:        statuses,
		Workflows:       workflows,
		Projects:        projects,
		Now:             now,
		Issues: []rawIssue{
			// Run 1: root finished, leftover rework child still in 待办 with no active task.
			issue("done-root", "", "done"),
			issue("leftover-child", "done-root", "todo"),
			// Run 2: root finished, child's latest task failed at the retry limit.
			issue("failed-root", "", "done"),
			issue("failed-child", "failed-root", "todo"),
			// Run 3: root finished, leftover child, but an earlier attempt failed first.
			issue("retried-root", "", "done"),
			issue("retried-child", "retried-root", "todo"),
			// Untouched backlog issue: not a pipeline run yet.
			issue("backlog-root", "", "todo"),
		},
		Tasks: []rawTask{
			task("failed-child", "failed", 3),
			task("retried-root", "failed", 1),
			task("retried-root", "completed", 2),
		},
	}

	snapshot := Build("", data, Options{})
	byID := map[string]RunSummary{}
	for _, run := range snapshot.Runs {
		byID[run.ID] = run
	}

	delivered := byID["done-root"]
	if delivered.Status != "delivered" {
		t.Fatalf("done-root status = %q, want delivered", delivered.Status)
	}
	if delivered.StatusReason != "根需求已完成" {
		t.Fatalf("done-root status_reason = %q, want 根需求已完成", delivered.StatusReason)
	}
	if delivered.RetryLimitExceeded {
		t.Fatalf("done-root retry_limit_exceeded = true, want false")
	}

	failed := byID["failed-root"]
	if failed.Status != "escalated" {
		t.Fatalf("failed-root status = %q, want escalated", failed.Status)
	}
	if !failed.RetryLimitExceeded {
		t.Fatalf("failed-root retry_limit_exceeded = false, want true")
	}

	retried := byID["retried-root"]
	if retried.Status != "delivered" {
		t.Fatalf("retried-root status = %q, want delivered (escalations must not leak across runs)", retried.Status)
	}
	if retried.StatusReason != "根需求已完成" {
		t.Fatalf("retried-root status_reason = %q, want 根需求已完成", retried.StatusReason)
	}
	if retried.RetryLimitExceeded {
		t.Fatalf("retried-root retry_limit_exceeded = true, want false after a later successful attempt")
	}
	if _, ok := byID["backlog-root"]; ok {
		t.Fatalf("backlog-root should not be projected as a run")
	}
	if len(snapshot.Runs) != 3 {
		t.Fatalf("runs = %d, want 3", len(snapshot.Runs))
	}
	if len(snapshot.Nodes) == 0 {
		t.Fatalf("nodes = 0, want projected nodes")
	}
	for _, node := range snapshot.Nodes {
		if node.Key != node.Identifier {
			t.Fatalf("node %s key = %q, want identifier %q", node.ID, node.Key, node.Identifier)
		}
		if node.Key == node.ID {
			t.Fatalf("node %s key should be human identifier, got raw id", node.ID)
		}
	}
}

func TestBuildBlockedStatusProjectsBlockedStuckItem(t *testing.T) {
	now := time.Date(2026, 12, 23, 9, 30, 0, 0, time.UTC)
	statuses := []rawStatus{
		{Key: "flow_design", Name: "方案设计", Category: "started"},
		{Key: "flow_dev", Name: "开发中", Category: "started"},
		{Key: "blocked", Name: "阻塞/需介入", Category: "started"},
		{Key: "done", Name: "已完成", Category: "done"},
	}
	blockedStep := rawStep{StatusKey: "blocked", NextStatusKey: "flow_dev", BackStatusKey: "flow_design"}
	blockedStep.Handler.Type = "member"
	devStep := rawStep{StatusKey: "flow_dev"}
	devStep.Handler.Type = "agent"
	designStep := rawStep{StatusKey: "flow_design"}
	designStep.Handler.Type = "agent"
	workflows := []rawWorkflow{{
		ID:        "wf-1",
		Name:      "线性研发流水线",
		IsDefault: true,
		Steps:     []rawStep{designStep, devStep, blockedStep},
	}}
	projects := []rawProject{{ID: "p-1", Title: "线性研发流水线", WorkflowID: "wf-1"}}
	completed := now.Add(-10 * time.Minute)

	data := rawData{
		WorkspacePrefix: "MUL",
		Statuses:        statuses,
		Workflows:       workflows,
		Projects:        projects,
		Now:             now,
		Issues: []rawIssue{{
			ID: "issue-blocked", Number: 245, Title: "需求管理列表缺少状态列与版本列", Status: "blocked",
			ProjectID: "p-1", CreatedAt: now.Add(-time.Hour), UpdatedAt: now.Add(-3 * time.Minute),
		}},
		Tasks: []rawTask{{
			ID: "task-1", IssueID: "issue-blocked", Status: "completed", Attempt: 1, MaxAttempts: 3,
			CreatedAt: now.Add(-15 * time.Minute), CompletedAt: &completed,
		}},
		Comments: []rawComment{{
			IssueID: "issue-blocked", Content: "集成冲突排查：需先决定分支集成顺序", AuthorType: "agent",
			At: now.Add(-3 * time.Minute),
		}},
	}

	snapshot := Build("", data, Options{})
	if len(snapshot.Nodes) != 1 {
		t.Fatalf("nodes = %d, want 1", len(snapshot.Nodes))
	}
	node := snapshot.Nodes[0]
	if node.Status != "blocked" {
		t.Fatalf("node status = %q, want blocked", node.Status)
	}
	if len(snapshot.Inbox.Escalations) != 0 {
		t.Fatalf("escalations = %d, want 0", len(snapshot.Inbox.Escalations))
	}
	if len(snapshot.Inbox.Stuck) != 1 {
		t.Fatalf("stuck = %d, want 1", len(snapshot.Inbox.Stuck))
	}
	stuck := snapshot.Inbox.Stuck[0]
	if stuck.Kind != "blocked" {
		t.Fatalf("stuck kind = %q, want blocked", stuck.Kind)
	}
	if stuck.StationKey != "blocked" || stuck.IssueStatus != "blocked" {
		t.Fatalf("stuck station/status = %q/%q, want blocked", stuck.StationKey, stuck.IssueStatus)
	}
	if stuck.CanRedispatch || stuck.CanTakeover || !stuck.CanTerminate {
		t.Fatalf("stuck capabilities = redispatch:%v takeover:%v terminate:%v, want false/false/true",
			stuck.CanRedispatch, stuck.CanTakeover, stuck.CanTerminate)
	}
	if stuck.Reason != "集成冲突排查：需先决定分支集成顺序" {
		t.Fatalf("stuck reason = %q, want latest comment excerpt", stuck.Reason)
	}
	if stuck.LatestTaskRun == nil || stuck.LatestTaskRun.TaskID == nil || *stuck.LatestTaskRun.TaskID != "task-1" {
		t.Fatalf("latest task run = %+v, want task-1", stuck.LatestTaskRun)
	}
	if stuck.Followup != nil {
		t.Fatalf("followup = %+v, want nil for blocked item", stuck.Followup)
	}
}

func TestBuildMemberGateGeneratesWaitingSignoff(t *testing.T) {
	now := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	statuses := []rawStatus{
		{Key: "todo", Name: "待办", Category: "unstarted"},
		{Key: "flow_design_review", Name: "方案确认", Category: "started"},
		{Key: "done", Name: "已完成", Category: "done"},
	}
	todoStep := rawStep{StatusKey: "todo"}
	todoStep.Handler.Type = "agent"
	todoStep.Handler.ID = "agent-1"
	reviewStep := rawStep{StatusKey: "flow_design_review"}
	reviewStep.Handler.Type = "member"
	reviewStep.Handler.ID = "member-1"
	reviewStep.NextStatusKey = "done"
	doneStep := rawStep{StatusKey: "done"}
	doneStep.Handler.Type = "none"
	workflows := []rawWorkflow{{
		ID:        "wf-1",
		Name:      "线性研发流水线",
		IsDefault: true,
		Steps:     []rawStep{todoStep, reviewStep, doneStep},
	}}
	projects := []rawProject{{ID: "p-1", Title: "线性研发流水线", WorkflowID: "wf-1"}}
	completed := now.Add(-5 * time.Minute)

	data := rawData{
		WorkspacePrefix: "MUL",
		Statuses:        statuses,
		Workflows:       workflows,
		Projects:        projects,
		Now:             now,
		Issues: []rawIssue{{
			ID: "issue-review", Number: 237, Title: "方案待确认", Status: "flow_design_review",
			ProjectID: "p-1", CreatedAt: now.Add(-30 * time.Minute), UpdatedAt: now.Add(-5 * time.Minute),
		}},
		Tasks: []rawTask{{
			ID: "task-1", IssueID: "issue-review", Status: "completed", Attempt: 1, MaxAttempts: 3,
			CreatedAt: now.Add(-15 * time.Minute), CompletedAt: &completed,
		}},
	}

	snapshot := Build("", data, Options{})
	if len(snapshot.Inbox.WaitingSignoffs) != 1 {
		t.Fatalf("waiting signoffs = %d, want 1 for the member-handled gate", len(snapshot.Inbox.WaitingSignoffs))
	}
	signoff := snapshot.Inbox.WaitingSignoffs[0]
	if signoff.StationKey != "flow_design_review" || signoff.StatusKey != "flow_design_review" {
		t.Fatalf("signoff station/status = %q/%q, want flow_design_review", signoff.StationKey, signoff.StatusKey)
	}
	if len(snapshot.MyTasks) != 1 || snapshot.MyTasks[0].ActionKind != "signoff" || !snapshot.MyTasks[0].ManualGate {
		t.Fatalf("my tasks = %+v, want one manual-gate signoff item", snapshot.MyTasks)
	}
	if len(snapshot.Nodes) != 1 || snapshot.Nodes[0].WorkPackage == nil || !snapshot.Nodes[0].WorkPackage.ManualGate {
		t.Fatalf("node work package = %+v, want manual gate flagged", snapshot.Nodes)
	}
	for _, station := range snapshot.Workflow.Stations {
		if station.StatusKey == "flow_design_review" && !station.ManualGate {
			t.Fatal("member-handled station is not flagged as a manual gate")
		}
	}
}
