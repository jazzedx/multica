package knowledgebase

import (
	"context"
	"strings"
	"testing"
	"time"
)

const sampleKnowledgeEntryDoc = `# 业务流程

### BP-003 订单审核
- 标题：订单审核
- 内容：客服在 30 分钟内完成审核并回复客户。
- 二级类型：系统
- 流程阶段：AS-IS
- 要点：线索 30 分钟未跟进自动回收；回收前需短信提醒
- 详细说明：审核入口在 [[客服工作台]]。
  超时后由 [[异常处理规则]] 兜底。
- 证据引用：MAT-001#p-09；MAT-002#p-03
- 负责人：王敏（客服组长）
- 更新时间：2026-12-24T12:40:00Z
- 来源：MAT-001
- 关联需求：VTX-349
- 状态：待确认
- 变更记录：
  - 2026-12-24T12:40:00Z · xuhaibo · 修改 · 内容、要点
  - 2026-12-23T09:00:00Z · ai-assistant · 新增 · 全部字段
`

func TestParseKnowledgeEntryNewFields(t *testing.T) {
	category, _ := KnowledgeCategoryByKey("business_process")
	parsed := ParseKnowledgeDoc(category, "业务流程", sampleKnowledgeEntryDoc)
	if len(parsed.Entries) != 1 {
		t.Fatalf("entries = %+v", parsed.Entries)
	}
	entry := parsed.Entries[0]
	if len(entry.Issues) != 0 {
		t.Fatalf("unexpected issues: %v", entry.Issues)
	}
	if entry.SecondaryType != "系统" || entry.FlowStage != "AS-IS" {
		t.Fatalf("secondary/flow stage not parsed: %+v", entry)
	}
	if len(entry.KeyPoints) != 2 || entry.KeyPoints[0] != "线索 30 分钟未跟进自动回收" || entry.KeyPoints[1] != "回收前需短信提醒" {
		t.Fatalf("key points = %v", entry.KeyPoints)
	}
	if entry.Details != "审核入口在 [[客服工作台]]。\n超时后由 [[异常处理规则]] 兜底。" {
		t.Fatalf("details = %q", entry.Details)
	}
	if len(entry.EvidenceRefs) != 2 || entry.EvidenceRefs[0] != "MAT-001#p-09" {
		t.Fatalf("evidence refs = %v", entry.EvidenceRefs)
	}
	if entry.Owner != "王敏（客服组长）" || entry.UpdatedAt != "2026-12-24T12:40:00Z" {
		t.Fatalf("owner/updated = %q / %q", entry.Owner, entry.UpdatedAt)
	}
	if len(entry.ChangeLog) != 2 || entry.ChangeLog[0].Actor != "xuhaibo" || entry.ChangeLog[0].Summary != "内容、要点" {
		t.Fatalf("change log = %+v", entry.ChangeLog)
	}
}

func TestParseKnowledgeEntryLegacyDocHasZeroNewFields(t *testing.T) {
	category, _ := KnowledgeCategoryByKey("business_rule")
	content := "### BR-001 退款规则\n- 标题：退款规则\n- 内容：7 天内可退款\n- 来源：MAT-001\n- 关联需求：MULT-1\n- 状态：待确认\n"
	parsed := ParseKnowledgeDoc(category, "业务规则", content)
	if len(parsed.Entries) != 1 || len(parsed.Entries[0].Issues) != 0 {
		t.Fatalf("legacy doc must parse cleanly: %+v", parsed.Entries)
	}
	entry := parsed.Entries[0]
	if entry.SecondaryType != "" || entry.FlowStage != "" || len(entry.KeyPoints) != 0 ||
		entry.Details != "" || len(entry.EvidenceRefs) != 0 || entry.Owner != "" ||
		entry.UpdatedAt != "" || len(entry.ChangeLog) != 0 {
		t.Fatalf("legacy doc must yield zero new fields: %+v", entry)
	}
}

func TestParseDetailsBlockStopsAtNextField(t *testing.T) {
	category, _ := KnowledgeCategoryByKey("business_process")
	content := "### BP-001 流程\n- 标题：流程\n- 内容：摘要\n- 详细说明：第一行\n  第二行\n\n  第四行\n- 负责人：张三\n- 来源：MAT-001\n- 关联需求：MULT-1\n- 状态：待确认\n"
	parsed := ParseKnowledgeDoc(category, "业务流程", content)
	entry := parsed.Entries[0]
	if entry.Details != "第一行\n第二行\n\n第四行" {
		t.Fatalf("details multi-line block = %q", entry.Details)
	}
	if entry.Owner != "张三" {
		t.Fatalf("field after block was swallowed: %+v", entry)
	}
}

func TestParseKeyPointsAndEvidenceRefsValidation(t *testing.T) {
	category, _ := KnowledgeCategoryByKey("business_rule")
	content := "### BR-001 规则\n- 标题：规则\n- 内容：内容\n- 要点：甲;;丙；\n- 证据引用：MAT-001＃p-09;NotARef;mat-002#p-03\n- 来源：MAT-001\n- 关联需求：MULT-1\n- 状态：待确认\n"
	parsed := ParseKnowledgeDoc(category, "业务规则", content)
	entry := parsed.Entries[0]
	if len(entry.KeyPoints) != 2 || entry.KeyPoints[0] != "甲" || entry.KeyPoints[1] != "丙" {
		t.Fatalf("key points = %v", entry.KeyPoints)
	}
	if len(entry.EvidenceRefs) != 2 || entry.EvidenceRefs[0] != "MAT-001#p-09" || entry.EvidenceRefs[1] != "MAT-002#p-03" {
		t.Fatalf("evidence refs = %v", entry.EvidenceRefs)
	}
	if !strings.Contains(strings.Join(entry.Issues, "|"), "证据引用格式") {
		t.Fatalf("invalid refs must be reported: %v", entry.Issues)
	}
}

func TestParseSecondaryTypeAndFlowStageValidation(t *testing.T) {
	bp, _ := KnowledgeCategoryByKey("business_process")
	// Cross-category: 风险 on a business-process page is kept and reported.
	parsed := ParseKnowledgeDoc(bp, "业务流程", "### BP-001 流程\n- 标题：流程\n- 内容：内容\n- 二级类型：风险\n- 流程阶段：to-be\n- 来源：MAT-001\n- 关联需求：MULT-1\n- 状态：待确认\n")
	entry := parsed.Entries[0]
	if entry.SecondaryType != "风险" {
		t.Fatalf("cross-category value must be kept: %+v", entry)
	}
	if !strings.Contains(strings.Join(entry.Issues, "|"), "二级类型与当前类别不匹配") {
		t.Fatalf("cross-category mismatch must be reported: %v", entry.Issues)
	}
	if entry.FlowStage != "TO-BE" {
		t.Fatalf("flow stage must be upper-cased: %q", entry.FlowStage)
	}

	// Invalid whitelist value and a flow stage on a non-business-process page.
	parsed = ParseKnowledgeDoc(bp, "业务流程", "### BP-002 流程\n- 标题：流程\n- 内容：内容\n- 二级类型：流程\n- 流程阶段：CURRENT\n- 来源：MAT-001\n- 关联需求：MULT-1\n- 状态：待确认\n")
	entry = parsed.Entries[0]
	issues := strings.Join(entry.Issues, "|")
	if !strings.Contains(issues, "二级类型需为") || !strings.Contains(issues, "流程阶段需为") {
		t.Fatalf("invalid secondary/flow stage must be reported: %v", entry.Issues)
	}

	rule, _ := KnowledgeCategoryByKey("business_rule")
	parsed = ParseKnowledgeDoc(rule, "业务规则", "### BR-001 规则\n- 标题：规则\n- 内容：内容\n- 流程阶段：AS-IS\n- 来源：MAT-001\n- 关联需求：MULT-1\n- 状态：待确认\n")
	if !strings.Contains(strings.Join(parsed.Entries[0].Issues, "|"), "流程阶段需为") {
		t.Fatalf("flow stage on non-business-process must be reported: %v", parsed.Entries[0].Issues)
	}
}

func TestKnowledgeEntryRenderRoundTrip(t *testing.T) {
	input := KnowledgeEntryInput{
		ID:                  "BP-003",
		Title:               "订单审核",
		Content:             "客服在 30 分钟内完成审核并回复客户。",
		SecondaryType:       "系统",
		FlowStage:           "AS-IS",
		KeyPoints:           []string{"线索 30 分钟未跟进自动回收", "回收前需短信提醒"},
		Details:             "审核入口在 [[客服工作台]]。\n超时后由 [[异常处理规则]] 兜底。",
		EvidenceRefs:        []string{"MAT-001#p-09", "MAT-002#p-03"},
		Owner:               "王敏（客服组长）",
		UpdatedAt:           "2026-12-24T12:40:00Z",
		ChangeLog:           []ChangeRecord{{At: "2026-12-24T12:40:00Z", Actor: "xuhaibo", Action: "修改", Summary: "内容、要点"}},
		Source:              "MAT-001",
		RelatedRequirements: []string{"VTX-349"},
		Status:              EntryStatusPending,
	}
	rendered, err := RenderKnowledgeEntry(input)
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	if !strings.Contains(rendered, "- 详细说明：审核入口在 [[客服工作台]]。\n  超时后由 [[异常处理规则]] 兜底。\n") {
		t.Fatalf("details not rendered as indented block:\n%s", rendered)
	}
	if strings.Index(rendered, "- 二级类型：") > strings.Index(rendered, "- 来源：") {
		t.Fatalf("new fields must precede 来源:\n%s", rendered)
	}
	if strings.Index(rendered, "- 变更记录：") < strings.Index(rendered, "- 状态：") {
		t.Fatalf("change log must follow 状态:\n%s", rendered)
	}

	category, _ := KnowledgeCategoryByKey("business_process")
	parsed := ParseKnowledgeDoc(category, "业务流程", rendered)
	if len(parsed.Entries) != 1 || len(parsed.Entries[0].Issues) != 0 {
		t.Fatalf("round trip must parse cleanly: %+v", parsed.Entries)
	}
	entry := parsed.Entries[0]
	if entry.SecondaryType != input.SecondaryType || entry.FlowStage != input.FlowStage {
		t.Fatalf("secondary/flow stage round trip failed: %+v", entry)
	}
	if strings.Join(entry.KeyPoints, "；") != strings.Join(input.KeyPoints, "；") {
		t.Fatalf("key points round trip: %v", entry.KeyPoints)
	}
	if entry.Details != input.Details {
		t.Fatalf("details round trip: %q", entry.Details)
	}
	if strings.Join(entry.EvidenceRefs, "；") != strings.Join(input.EvidenceRefs, "；") {
		t.Fatalf("evidence round trip: %v", entry.EvidenceRefs)
	}
	if entry.Owner != input.Owner || entry.UpdatedAt != input.UpdatedAt {
		t.Fatalf("owner/updated round trip: %+v", entry)
	}
	if len(entry.ChangeLog) != 1 || entry.ChangeLog[0].Summary != "内容、要点" {
		t.Fatalf("change log round trip: %+v", entry.ChangeLog)
	}

	empty, err := RenderKnowledgeEntry(KnowledgeEntryInput{
		ID: "BR-001", Title: "规则", Content: "内容", Source: "MAT-001",
		RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	})
	if err != nil {
		t.Fatalf("render empty: %v", err)
	}
	for _, label := range []string{"二级类型", "流程阶段", "要点", "详细说明", "证据引用", "负责人", "更新时间", "变更记录"} {
		if strings.Contains(empty, "- "+label+"：") {
			t.Fatalf("empty %s must not be rendered:\n%s", label, empty)
		}
	}
}

func TestRenderKnowledgeEntryRejectsInvalidSecondaryTypeAndFlowStage(t *testing.T) {
	_, err := RenderKnowledgeEntry(KnowledgeEntryInput{
		ID: "BP-001", Title: "流程", Content: "内容", SecondaryType: "流程",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	})
	if err == nil {
		t.Fatal("invalid secondary type must be rejected")
	}
	_, err = RenderKnowledgeEntry(KnowledgeEntryInput{
		ID: "BP-001", Title: "流程", Content: "内容", FlowStage: "CURRENT",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	})
	if err == nil {
		t.Fatal("invalid flow stage must be rejected")
	}
	// Cross-category secondary type is preserved, not rejected.
	if _, err := RenderKnowledgeEntry(KnowledgeEntryInput{
		ID: "BP-001", Title: "流程", Content: "内容", SecondaryType: "风险",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}); err != nil {
		t.Fatalf("cross-category secondary type must render: %v", err)
	}
}

func TestWriteUpsertAppendsChangeLogAndRefreshesUpdatedAt(t *testing.T) {
	store := newFakeStore()
	if _, err := Ensure(context.Background(), store, testEnsureInput()); err != nil {
		t.Fatalf("ensure: %v", err)
	}
	upsert := writeTestInput(WriteActionUpsert)
	upsert.CategoryKey = "business_process"
	upsert.Entries = []KnowledgeEntryInput{{
		ID: "BP-001", Title: "订单审核", Content: "客服审核",
		SecondaryType: "系统", FlowStage: "as-is",
		KeyPoints:    []string{"线索 30 分钟未跟进自动回收"},
		Details:      "审核入口在 [[客服工作台]]。\n超时后兜底。",
		EvidenceRefs: []string{"MAT-001#p-09"},
		Owner:        "王敏",
		Source:       "MAT-001", RelatedRequirements: []string{"VTX-349"}, Status: EntryStatusPending,
	}}
	result, err := WriteEntries(context.Background(), store, upsert)
	if err != nil {
		t.Fatalf("upsert: %v", err)
	}
	entry := result.Entries[0]
	if entry.UpdatedAt != "2026-12-17T10:00:00Z" {
		t.Fatalf("updated_at not refreshed: %q", entry.UpdatedAt)
	}
	if len(entry.ChangeLog) != 1 || entry.ChangeLog[0].Action != "新增" || entry.ChangeLog[0].Summary != "全部字段" || entry.ChangeLog[0].Actor != "张三" {
		t.Fatalf("change log on create = %+v", entry.ChangeLog)
	}
	if entry.FlowStage != "AS-IS" || entry.SecondaryType != "系统" || entry.Owner != "王敏" {
		t.Fatalf("new fields not persisted: %+v", entry)
	}

	upsert.BaseRevision = result.Documents[0].Revision
	upsert.Now = time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
	upsert.Entries[0].Content = "客服在 30 分钟内审核"
	upsert.Entries[0].KeyPoints = []string{"线索 30 分钟未跟进自动回收", "回收前需短信提醒"}
	result, err = WriteEntries(context.Background(), store, upsert)
	if err != nil {
		t.Fatalf("upsert update: %v", err)
	}
	entry = result.Entries[0]
	if entry.UpdatedAt != "2026-12-18T10:00:00Z" {
		t.Fatalf("updated_at not refreshed on update: %q", entry.UpdatedAt)
	}
	if len(entry.ChangeLog) != 2 || entry.ChangeLog[1].Action != "修改" {
		t.Fatalf("change log on update = %+v", entry.ChangeLog)
	}
	if entry.ChangeLog[1].Summary != "内容、要点" {
		t.Fatalf("changed labels = %q", entry.ChangeLog[1].Summary)
	}
}

func TestWriteUpsertCapsChangeLogAtTwentyRecords(t *testing.T) {
	store := newFakeStore()
	if _, err := Ensure(context.Background(), store, testEnsureInput()); err != nil {
		t.Fatalf("ensure: %v", err)
	}
	upsert := writeTestInput(WriteActionUpsert)
	var revision int64
	for index := 0; index < 25; index++ {
		upsert.BaseRevision = revision
		upsert.CategoryKey = "business_rule"
		upsert.Now = time.Date(2026, 12, 17, 10, index, 0, 0, time.UTC)
		content := "内容 " + strings.Repeat("字", index)
		upsert.Entries = []KnowledgeEntryInput{{
			ID: "BR-001", Title: "规则", Content: content, Source: "MAT-001",
			RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
		}}
		result, err := WriteEntries(context.Background(), store, upsert)
		if err != nil {
			t.Fatalf("upsert #%d: %v", index, err)
		}
		revision = result.Documents[0].Revision
	}
	for _, doc := range store.docs {
		if doc.Title != "业务规则" {
			continue
		}
		parsed := ParseKnowledgeDoc(KnowledgeCategory{Key: "business_rule", Title: "业务规则", Prefix: "BR"}, doc.Title, doc.Content)
		entry := parsed.Entries[0]
		if len(entry.ChangeLog) != maxChangeLogRecords {
			t.Fatalf("change log length = %d, want %d", len(entry.ChangeLog), maxChangeLogRecords)
		}
		if entry.ChangeLog[len(entry.ChangeLog)-1].At != "2026-12-17T10:24:00Z" {
			t.Fatalf("newest record must be last: %+v", entry.ChangeLog[len(entry.ChangeLog)-1])
		}
		return
	}
	t.Fatal("业务规则 doc not found")
}

func TestRenderKnowledgeEntryTruncatesChangeLogSummary(t *testing.T) {
	long := strings.Repeat("字", 120)
	rendered, err := RenderKnowledgeEntry(KnowledgeEntryInput{
		ID: "BR-001", Title: "规则", Content: "内容", Source: "MAT-001",
		Status:    EntryStatusPending,
		ChangeLog: []ChangeRecord{{At: "2026-12-24T12:40:00Z", Actor: "xuhaibo", Action: "修改", Summary: long}},
	})
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	parsed := ParseKnowledgeDoc(KnowledgeCategory{Key: "business_rule", Title: "业务规则", Prefix: "BR"}, "业务规则", "# 业务规则\n\n"+rendered)
	summary := parsed.Entries[0].ChangeLog[0].Summary
	if len([]rune(summary)) != maxChangeRecordSummaryLen {
		t.Fatalf("summary runes = %d, want %d", len([]rune(summary)), maxChangeRecordSummaryLen)
	}
	if summary != strings.Repeat("字", maxChangeRecordSummaryLen) {
		t.Fatalf("summary must be the first %d runes, got %q", maxChangeRecordSummaryLen, summary)
	}
}

func TestWriteActionsAppendChangeRecords(t *testing.T) {
	store := newFakeStore()
	if _, err := Ensure(context.Background(), store, testEnsureInput()); err != nil {
		t.Fatalf("ensure: %v", err)
	}
	upsert := writeTestInput(WriteActionUpsert)
	upsert.CategoryKey = "business_rule"
	upsert.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "规则", Content: "内容", Source: "MAT-001",
		RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	result, err := WriteEntries(context.Background(), store, upsert)
	if err != nil {
		t.Fatalf("upsert: %v", err)
	}
	revision := result.Documents[0].Revision

	readEntry := func() KnowledgeEntry {
		t.Helper()
		for _, doc := range store.docs {
			if doc.Title != "业务规则" {
				continue
			}
			parsed := ParseKnowledgeDoc(KnowledgeCategory{Key: "business_rule", Title: "业务规则", Prefix: "BR"}, doc.Title, doc.Content)
			for _, item := range parsed.Entries {
				if item.ID == "BR-001" {
					return item
				}
			}
		}
		t.Fatal("BR-001 not found")
		return KnowledgeEntry{}
	}
	run := func(action string, mutate func(*WriteInput)) KnowledgeEntry {
		t.Helper()
		input := writeTestInput(action)
		input.CategoryKey = "business_rule"
		input.EntryID = "BR-001"
		input.BaseRevision = revision
		if mutate != nil {
			mutate(&input)
		}
		result, err := WriteEntries(context.Background(), store, input)
		if err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		if len(result.Documents) > 0 {
			revision = result.Documents[0].Revision
		}
		return readEntry()
	}

	entry := run(WriteActionConfirm, nil)
	last := entry.ChangeLog[len(entry.ChangeLog)-1]
	if last.Action != "确认" || last.Summary != "状态 待确认 → 已确认" {
		t.Fatalf("confirm record = %+v", last)
	}

	// Repeating the same action is idempotent and must not append.
	entry = run(WriteActionConfirm, nil)
	if len(entry.ChangeLog) != 2 {
		t.Fatalf("idempotent confirm must not append: %+v", entry.ChangeLog)
	}

	entry = run(WriteActionUnconfirm, nil)
	last = entry.ChangeLog[len(entry.ChangeLog)-1]
	if last.Action != "解除确认" || last.Summary != "状态 已确认 → 待确认" {
		t.Fatalf("unconfirm record = %+v", last)
	}

	entry = run(WriteActionDeprecate, nil)
	last = entry.ChangeLog[len(entry.ChangeLog)-1]
	if last.Action != "废弃" || last.Summary != "状态 待确认 → 已废弃" {
		t.Fatalf("deprecate record = %+v", last)
	}

	entry = run(WriteActionArbitrate, func(input *WriteInput) { input.Decision = "采用新规则" })
	last = entry.ChangeLog[len(entry.ChangeLog)-1]
	if last.Action != "裁决" || last.Summary != "裁决 无 → 采用新规则" {
		t.Fatalf("arbitrate record = %+v", last)
	}
}

func TestWriteGuardsStayInPlaceWithNewFields(t *testing.T) {
	store := newFakeStore()
	if _, err := Ensure(context.Background(), store, testEnsureInput()); err != nil {
		t.Fatalf("ensure: %v", err)
	}
	human := writeTestInput(WriteActionUpsert)
	human.CategoryKey = "business_process"
	human.Entries = []KnowledgeEntryInput{{
		ID: "BP-001", Title: "流程", Content: "内容", SecondaryType: "系统",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusConfirmed,
	}}
	result, err := WriteEntries(context.Background(), store, human)
	if err != nil {
		t.Fatalf("human confirmed upsert: %v", err)
	}
	machine := writeTestInput(WriteActionUpsert)
	machine.CategoryKey = "business_process"
	machine.BaseRevision = result.Documents[0].Revision
	machine.Actor = WriteActor{Type: "agent", ID: "00000000-0000-0000-0000-0000000000aa", Human: false}
	machine.Entries = []KnowledgeEntryInput{{
		ID: "BP-001", Title: "流程", Content: "被覆盖", SecondaryType: "系统",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	_, err = WriteEntries(context.Background(), store, machine)
	writeErr, ok := err.(*WriteError)
	if !ok || writeErr.Status != 403 || writeErr.Code != "confirmed_locked" {
		t.Fatalf("non-human confirmed overwrite must stay forbidden: %v", err)
	}
}
