package unifiedpipeline

import (
	"strings"
	"testing"
)

func archiveIssue(id, identifier, title, parentID, status string) ArchiveIssue {
	return ArchiveIssue{ID: id, Identifier: identifier, Title: title, ParentID: parentID, Status: status}
}

func joinLines(lines ...string) string { return strings.Join(lines, "\n") }

func TestBuildArchiveDocSummarizesACompleteRun(t *testing.T) {
	root := archiveIssue("root-1", "MUL-100", "导出报表", "", "backlog")
	features := []ArchiveIssue{
		archiveIssue("f-1", "MUL-101", "报表配置", root.ID, "backlog"),
		archiveIssue("f-2", "MUL-102", "导出能力", root.ID, "backlog"),
	}
	requirements := []ArchiveIssue{
		archiveIssue("r-1", "MUL-111", "选择字段", "f-1", "backlog"),
		archiveIssue("r-2", "MUL-112", "定时导出", "f-2", "backlog"),
	}
	tasks := []ArchiveIssue{
		archiveIssue("t-1", "MUL-201", "字段选择器", "r-1", "done"),
		archiveIssue("t-2", "MUL-202", "调度器", "r-2", "todo"),
	}
	got := BuildArchiveDoc(ArchiveDocInput{
		Tree: ArchiveRequirementTree{Root: root, Features: features, Requirements: requirements, Tasks: tasks},
		Artifacts: []StepArtifact{
			{Step: "station_1", Title: "调研报告", DocID: "doc-1"},
			{Step: "station_3", Title: "导出报表 PRD", DocID: "doc-2", Kind: "prd"},
			{Step: "station_9", Title: "发布复盘纪要"},
		},
		ApprovedGates: []string{"gate_1", "gate_3", "archive_confirm"},
		PRDContent: joinLines(
			"## 验收标准",
			"",
			"- [x] 支持选择字段 [MUL-111](mention://issue/MUL-111)",
			"- [ ] 支持定时导出 [MUL-112](mention://issue/MUL-112)",
		),
	}, ArchiveFolderDestination{ParentTitle: "需求池", Title: "知识沉淀"})

	if got.Folder != (ArchiveFolderDestination{ParentTitle: "需求池", Title: "知识沉淀"}) {
		t.Fatalf("folder = %+v", got.Folder)
	}
	if got.Title != "导出报表 知识沉淀归档" {
		t.Fatalf("title = %q", got.Title)
	}
	want := joinLines(
		"# 导出报表 知识沉淀归档",
		"",
		"- 需求项：[MUL-100](mention://issue/MUL-100)",
		"",
		"## 一、阶段产物",
		"",
		"| 阶段 | 产物 |",
		"| --- | --- |",
		"| 需求调研 | [调研报告](mention://doc/doc-1) |",
		"| PRD 定稿 | [导出报表 PRD](mention://doc/doc-2) |",
		"| 发布复盘 | 发布复盘纪要 |",
		"",
		"## 二、门禁签字记录",
		"",
		"| 门禁 | 签字 |",
		"| --- | --- |",
		"| G1 材料确认 | 已签 |",
		"| G2 范围确认 | 未签 |",
		"| G3 PRD 确认 | 已签 |",
		"| G4 设计确认 | 未签 |",
		"| G5 契约确认 | 未签 |",
		"| G6 粒度确认 | 未签 |",
		"| G7 提测确认 | 未签 |",
		"| G8 验收确认 | 未签 |",
		"| G9 发布确认 | 未签 |",
		"| 归档确认 | 已签 |",
		"",
		"## 三、需求覆盖情况",
		"",
		"- 一级特性：2 个",
		"- 二级需求：2 个",
		"- 实现任务：2 个，已完成 1 个",
		"- 验收标准：共 2 条，已覆盖 2 条，未覆盖 0 条",
		"- 需求树结构：完整",
		"",
		"未覆盖的验收标准：无",
		"",
	)
	if got.Content != want {
		t.Fatalf("content mismatch\nwant:\n%s\ngot:\n%s", want, got.Content)
	}
}

func TestBuildArchiveDocRendersEmptyData(t *testing.T) {
	root := archiveIssue("root-1", "MUL-100", "导出报表", "", "backlog")
	got := BuildArchiveDoc(ArchiveDocInput{
		Tree: ArchiveRequirementTree{Root: root},
	}, ArchiveFolderDestination{ParentTitle: "需求池", Title: "知识沉淀"})

	want := joinLines(
		"# 导出报表 知识沉淀归档",
		"",
		"- 需求项：[MUL-100](mention://issue/MUL-100)",
		"",
		"## 一、阶段产物",
		"",
		"暂无阶段产物。",
		"",
		"## 二、门禁签字记录",
		"",
		"| 门禁 | 签字 |",
		"| --- | --- |",
		"| G1 材料确认 | 未签 |",
		"| G2 范围确认 | 未签 |",
		"| G3 PRD 确认 | 未签 |",
		"| G4 设计确认 | 未签 |",
		"| G5 契约确认 | 未签 |",
		"| G6 粒度确认 | 未签 |",
		"| G7 提测确认 | 未签 |",
		"| G8 验收确认 | 未签 |",
		"| G9 发布确认 | 未签 |",
		"| 归档确认 | 未签 |",
		"",
		"## 三、需求覆盖情况",
		"",
		"- 一级特性：0 个",
		"- 二级需求：0 个",
		"- 实现任务：0 个，已完成 0 个",
		"- 验收标准：共 0 条，已覆盖 0 条，未覆盖 0 条",
		"- 需求树结构：存在问题",
		"  - 特性清单为空：请先创建一级特性子 Issue",
		"",
		"未覆盖的验收标准：无",
		"",
	)
	if got.Content != want {
		t.Fatalf("content mismatch\nwant:\n%s\ngot:\n%s", want, got.Content)
	}
}

func TestBuildArchiveDocLeavesUnsignedGates(t *testing.T) {
	root := archiveIssue("root-1", "MUL-100", "导出报表", "", "backlog")
	got := BuildArchiveDoc(ArchiveDocInput{
		Tree:          ArchiveRequirementTree{Root: root},
		ApprovedGates: []string{"gate_1"},
	}, ArchiveFolderDestination{ParentTitle: "需求池", Title: "知识沉淀"})

	if !strings.Contains(got.Content, "| G1 材料确认 | 已签 |") {
		t.Fatal("G1 should be signed")
	}
	if !strings.Contains(got.Content, "| G2 范围确认 | 未签 |") {
		t.Fatal("G2 should be unsigned")
	}
	if !strings.Contains(got.Content, "| 归档确认 | 未签 |") {
		t.Fatal("archive confirmation should be unsigned")
	}
	if n := strings.Count(got.Content, "未签"); n != 9 {
		t.Fatalf("unsigned gate count = %d, want 9", n)
	}
}

func TestBuildArchiveDocReportsIncompleteTreeAndUncoveredCriteria(t *testing.T) {
	root := archiveIssue("root-1", "MUL-100", "导出报表", "", "backlog")
	features := []ArchiveIssue{archiveIssue("f-1", "MUL-101", "报表配置", root.ID, "backlog")}
	requirements := []ArchiveIssue{archiveIssue("r-1", "MUL-111", "选择字段", root.ID, "backlog")}
	tasks := []ArchiveIssue{archiveIssue("t-1", "MUL-201", "字段选择器", "r-1", "todo")}
	got := BuildArchiveDoc(ArchiveDocInput{
		Tree:          ArchiveRequirementTree{Root: root, Features: features, Requirements: requirements, Tasks: tasks},
		PRDContent:    "## 验收标准\n- [ ] 支持审计日志 [MUL-999](mention://issue/MUL-999)",
		ApprovedGates: nil,
	}, ArchiveFolderDestination{ParentTitle: "需求池", Title: "知识沉淀"})

	for _, want := range []string{
		"- 一级特性：1 个",
		"- 二级需求：1 个",
		"- 实现任务：1 个，已完成 0 个",
		"- 验收标准：共 1 条，已覆盖 0 条，未覆盖 1 条",
		"- 需求树结构：存在问题",
		"  - MUL-111 未挂在一级特性下",
		"  - MUL-101 还没有二级需求",
		"未覆盖的验收标准：",
		"- 支持审计日志",
	} {
		if !strings.Contains(got.Content, want) {
			t.Fatalf("content missing %q\n%s", want, got.Content)
		}
	}
}

func TestReadArchiveConfirmations(t *testing.T) {
	businessOnly := ReadArchiveConfirmations([]string{"gate_8"})
	if !businessOnly.Business || businessOnly.Engineering || businessOnly.Complete {
		t.Fatalf("business only confirmations = %+v", businessOnly)
	}
	engineeringOnly := ReadArchiveConfirmations([]string{"archive_confirm"})
	if engineeringOnly.Business || !engineeringOnly.Engineering || engineeringOnly.Complete {
		t.Fatalf("engineering only confirmations = %+v", engineeringOnly)
	}
	both := ReadArchiveConfirmations([]string{"gate_9", "archive_confirm"})
	if !both.Business || !both.Engineering || !both.Complete {
		t.Fatalf("dual confirmations = %+v", both)
	}
	explicit := ReadArchiveConfirmations([]string{ArchiveBusinessConfirmGate, ArchiveEngineeringConfirmGate})
	if !explicit.Complete {
		t.Fatalf("explicit confirmations = %+v", explicit)
	}
}

func TestBuildDualArchiveDocsSeparatesArtifacts(t *testing.T) {
	root := archiveIssue("root-1", "MUL-100", "导出报表", "", "done")
	tree := ArchiveRequirementTree{
		Root: root,
		Features: []ArchiveIssue{
			archiveIssue("f-1", "MUL-101", "报表配置", root.ID, "backlog"),
		},
		Requirements: []ArchiveIssue{
			archiveIssue("r-1", "MUL-111", "选择字段", "f-1", "backlog"),
		},
		Tasks: []ArchiveIssue{
			archiveIssue("t-1", "MUL-201", "字段选择器", "r-1", "done"),
		},
	}
	input := ArchiveDocInput{
		Tree:             tree,
		BusinessNotes:    []string{"业务术语：导出任务"},
		EngineeringRules: []string{"复用字段选择组件"},
		ApprovedGates:    []string{"gate_8", "archive_confirm"},
		PRDContent:       "## 验收标准\n- [x] 支持选择字段 [MUL-111](mention://issue/MUL-111)",
	}
	folder := ArchiveFolderDestination{ParentTitle: "需求池", Title: "知识沉淀"}

	notReady := BuildDualArchiveDocs(ArchiveDocInput{
		Tree:          tree,
		ApprovedGates: []string{"archive_confirm"},
	}, folder)
	if notReady.Ready {
		t.Fatal("single confirmation must not be ready")
	}

	got := BuildDualArchiveDocs(input, folder)
	if !got.Ready || !got.Confirmations.Complete {
		t.Fatalf("dual confirmations not complete: %+v", got.Confirmations)
	}
	if got.Business.Title != "导出报表 业务知识归档" || got.Engineering.Title != "导出报表 工程实践归档" {
		t.Fatalf("dual titles = %q / %q", got.Business.Title, got.Engineering.Title)
	}
	for _, want := range []string{
		"## 二、业务说明",
		"- 业务术语：导出任务",
		"- 验收标准：共 1 条，已覆盖 1 条，未覆盖 0 条",
		"- 双确认状态：已完成",
	} {
		if !strings.Contains(got.Business.Content, want) {
			t.Fatalf("business archive missing %q\n%s", want, got.Business.Content)
		}
	}
	if strings.Contains(got.Business.Content, "复用字段选择组件") {
		t.Fatalf("engineering rule leaked into business archive:/n%s", got.Business.Content)
	}
	for _, want := range []string{
		"## 二、实现任务清单",
		"| [MUL-201](mention://issue/MUL-201) 字段选择器 | 已完成 |",
		"- 复用字段选择组件",
		"- 双确认状态：已完成",
	} {
		if !strings.Contains(got.Engineering.Content, want) {
			t.Fatalf("engineering archive missing %q\n%s", want, got.Engineering.Content)
		}
	}
	if strings.Contains(got.Engineering.Content, "业务术语：导出任务") {
		t.Fatalf("business note leaked into engineering archive:/n%s", got.Engineering.Content)
	}
}
