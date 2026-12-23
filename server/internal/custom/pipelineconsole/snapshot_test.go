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
