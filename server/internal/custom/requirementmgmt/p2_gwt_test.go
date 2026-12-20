package requirementmgmt

import (
	"reflect"
	"strings"
	"testing"
)

const gwtPrdContent = `- 项目：项目一
- 关联需求：REQ-0241
- 文档类型：PRD

## 正文

### REQ-001 列表导出

### GWT-001 仅导出已审批订单
- Given：订单已审批
- When：用户点击导出
- Then：导出文件仅包含已审批订单

### GWT-002 空结果提示
- Given：筛选结果为空
- When：用户点击导出
- Then：提示无可导出数据

### REQ-002 导出审批
- GWT-003：Given 导出任务已提交 When 审批人拒绝 Then 导出任务取消
`

func TestParseGWTEntries(t *testing.T) {
	entries := ParseGWTEntries(gwtPrdContent)
	if len(entries) != 3 {
		t.Fatalf("entries = %#v, want 3", entries)
	}
	if entries[0].ID != "GWT-001" || entries[0].ReqID != "REQ-001" || entries[0].Then != "导出文件仅包含已审批订单" {
		t.Fatalf("first entry = %#v", entries[0])
	}
	if entries[2].ID != "GWT-003" || entries[2].ReqID != "REQ-002" || entries[2].When != "审批人拒绝" {
		t.Fatalf("inline entry = %#v", entries[2])
	}
}

func TestTaskTraceProblemsRequireGWTRefsAndContractVersion(t *testing.T) {
	entries := ParseGWTEntries(gwtPrdContent)
	tasks := []TaskCardTrace{
		{IssueID: "task-1", Title: "导出筛选任务", Level: LevelTask, GWTRefs: []string{"GWT-001"}, ContractVersion: "contract@1"},
		{IssueID: "task-2", Title: "审批联动任务", Level: LevelTask, GWTRefs: []string{"GWT-003"}, ContractVersion: "contract@1"},
	}
	if problems := TaskTraceProblems(TaskTraceInput{Tasks: tasks, Entries: entries, ContractVersion: "contract@1"}); len(problems) != 0 {
		t.Fatalf("valid task trace problems = %v", problems)
	}
	tasks[0].GWTRefs = nil
	tasks[1].ContractVersion = "contract@0"
	tasks[1].GWTRefs = []string{"GWT-999"}
	problems := TaskTraceProblems(TaskTraceInput{Tasks: tasks, Entries: entries, ContractVersion: "contract@1"})
	joined := strings.Join(problems, "|")
	for _, want := range []string{"缺少承接的 L1 GWT", "不存在的 GWT", "契约版本"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("problems = %v, want %q", problems, want)
		}
	}
}

func TestParseTaskCardTraceAndContractVersion(t *testing.T) {
	description := "## 任务卡\n- GWT 条目：GWT-001、GWT-002\n- 契约版本：contract@1\n"
	trace := ParseTaskCardTrace("task-1", "导出筛选任务", description)
	if !reflect.DeepEqual(trace.GWTRefs, []string{"GWT-001", "GWT-002"}) || trace.ContractVersion != "contract@1" {
		t.Fatalf("trace = %#v", trace)
	}
	if got := ContractVersionFromPRD("- 契约版本：contract@1\n"); got != "contract@1" {
		t.Fatalf("contract version = %q", got)
	}
}

func TestUncoveredGWTListAndG8Problems(t *testing.T) {
	entries := ParseGWTEntries(gwtPrdContent)
	tasks := []TaskCardTrace{
		{IssueID: "task-1", Title: "导出筛选任务", Level: LevelTask, GWTRefs: []string{"GWT-001"}, ContractVersion: "contract@1"},
	}
	uncovered := UncoveredGWTList(entries, tasks)
	if !reflect.DeepEqual(uncovered, []string{"GWT-002", "GWT-003"}) {
		t.Fatalf("uncovered = %v", uncovered)
	}
	problems := G8UncoveredGWTProblems(entries, tasks)
	if len(problems) == 0 {
		t.Fatal("G8 uncovered GWT list must report problems")
	}
	lookup := GWTsForTask(tasks[0], entries)
	if len(lookup) != 1 || lookup[0].ID != "GWT-001" {
		t.Fatalf("task lookup = %#v", lookup)
	}
}
