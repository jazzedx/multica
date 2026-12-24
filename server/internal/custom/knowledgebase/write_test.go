package knowledgebase

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
)

func writeTestInput(action string) WriteInput {
	return WriteInput{
		WorkspaceID:  util.MustParseUUID("00000000-0000-0000-0000-000000000001"),
		ProjectID:    util.MustParseUUID(sampleProjectID),
		ProjectName:  "支付中台",
		CategoryKey:  "business_rule",
		Action:       action,
		BaseRevision: 1,
		Actor: WriteActor{
			Type:  "member",
			ID:    "00000000-0000-0000-0000-000000000099",
			Name:  "张三",
			Human: true,
		},
		Now: time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC),
	}
}

func testRuleDoc(t *testing.T, store *fakeStore) string {
	t.Helper()
	if _, err := Ensure(context.Background(), store, testEnsureInput()); err != nil {
		t.Fatalf("ensure: %v", err)
	}
	for _, doc := range store.docs {
		if doc.Title == "业务规则" {
			return util.UUIDToString(doc.ID)
		}
	}
	t.Fatal("rule doc not created")
	return ""
}

func TestWriteEntriesHumanConfirmRecordsMetadataAndNewRevision(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)

	input := writeTestInput(WriteActionUpsert)
	input.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	if _, err := WriteEntries(context.Background(), store, input); err != nil {
		t.Fatalf("upsert: %v", err)
	}
	var revision int64
	for _, doc := range store.docs {
		if doc.Title == "业务规则" {
			revision = doc.Revision
		}
	}

	confirm := writeTestInput(WriteActionConfirm)
	confirm.EntryID = "BR-001"
	confirm.BaseRevision = revision
	result, err := WriteEntries(context.Background(), store, confirm)
	if err != nil {
		t.Fatalf("confirm: %v", err)
	}
	if len(result.Entries) != 1 {
		t.Fatalf("result entries = %+v", result.Entries)
	}
	entry := result.Entries[0]
	if entry.Status != EntryStatusConfirmed || entry.ConfirmedBy != "张三" ||
		entry.ConfirmedAt != "2026-12-17T10:00:00Z" || entry.ConfirmedRevision != revision {
		t.Fatalf("confirmation metadata not recorded: %+v", entry)
	}
	if result.Documents[0].Revision != revision+1 {
		t.Fatalf("confirm must create a new doc revision: %+v", result.Documents)
	}
}

func TestWriteEntriesBlocksNonHumanConfirmedWrites(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)

	confirm := writeTestInput(WriteActionUpsert)
	confirm.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusConfirmed,
	}}
	if _, err := WriteEntries(context.Background(), store, confirm); err != nil {
		t.Fatalf("human upsert confirmed: %v", err)
	}
	ruleDoc := store.docs[len(store.docs)-1]
	for _, doc := range store.docs {
		if doc.Title == "业务规则" {
			ruleDoc = doc
		}
	}

	machine := writeTestInput(WriteActionUpsert)
	machine.Actor = WriteActor{Type: "agent", ID: "00000000-0000-0000-0000-0000000000aa", Human: false}
	machine.BaseRevision = ruleDoc.Revision
	machine.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "被智能体覆盖",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	_, err := WriteEntries(context.Background(), store, machine)
	writeErr, ok := err.(*WriteError)
	if !ok || writeErr.Status != 403 {
		t.Fatalf("non-human overwrite must be forbidden, got %v", err)
	}

	machineConfirmed := writeTestInput(WriteActionUpsert)
	machineConfirmed.Actor = machine.Actor
	machineConfirmed.BaseRevision = ruleDoc.Revision
	machineConfirmed.Entries = []KnowledgeEntryInput{{
		ID: "BR-002", Title: "新规则", Content: "内容", Source: "MAT-001",
		RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusConfirmed,
	}}
	if _, err := WriteEntries(context.Background(), store, machineConfirmed); err == nil {
		t.Fatal("non-human must not write an 已确认 entry")
	}

	// A non-human pending entry is allowed when it does not touch a confirmed one.
	machinePending := machine
	machinePending.Entries = []KnowledgeEntryInput{{
		ID: "BR-003", Title: "草稿规则", Content: "待确认", Source: "MAT-001",
		RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	if _, err := WriteEntries(context.Background(), store, machinePending); err != nil {
		t.Fatalf("non-human pending insert must succeed: %v", err)
	}
}

func TestWriteEntriesArbitrationRecordsStructuredDecisionWithoutAppendingContent(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)

	upsert := writeTestInput(WriteActionUpsert)
	upsert.BaseRevision = 1
	upsert.CategoryKey = "open_question"
	upsert.Entries = []KnowledgeEntryInput{{
		ID: "OQ-001", Title: "发票规则", Content: "电子发票待确认",
		Source: "MAT-001", RelatedRequirements: []string{}, Status: EntryStatusPending,
	}}
	if _, err := WriteEntries(context.Background(), store, upsert); err != nil {
		t.Fatalf("upsert oq: %v", err)
	}
	var oqDoc int64
	for _, doc := range store.docs {
		if doc.Title == "待确认问题" {
			oqDoc = doc.Revision
		}
	}
	arbitrate := writeTestInput(WriteActionArbitrate)
	arbitrate.CategoryKey = "open_question"
	arbitrate.EntryID = "OQ-001"
	arbitrate.Decision = "覆盖更新"
	arbitrate.BaseRevision = oqDoc
	result, err := WriteEntries(context.Background(), store, arbitrate)
	if err != nil {
		t.Fatalf("arbitrate: %v", err)
	}
	entry := result.Entries[0]
	if entry.Content != "电子发票待确认" {
		t.Fatalf("arbitration must not append text to content: %q", entry.Content)
	}
	if entry.Arbitration != "覆盖更新" || entry.ArbitratedAt == "" || entry.Status != EntryStatusConfirmed {
		t.Fatalf("arbitration fields not recorded: %+v", entry)
	}
	if result.Documents[0].Revision != oqDoc+1 {
		t.Fatalf("arbitration must produce a new revision: %+v", result.Documents)
	}
}

func TestWriteEntriesRequiresConfirmOverwriteForConfirmedUpsert(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)

	create := writeTestInput(WriteActionUpsert)
	create.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{}, Status: EntryStatusConfirmed,
	}}
	if _, err := WriteEntries(context.Background(), store, create); err != nil {
		t.Fatalf("create confirmed: %v", err)
	}
	var revision int64 = 1
	for _, doc := range store.docs {
		if doc.Title == "业务规则" {
			revision = doc.Revision
		}
	}

	overwrite := writeTestInput(WriteActionUpsert)
	overwrite.BaseRevision = revision
	overwrite.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "14 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{}, Status: EntryStatusConfirmed,
	}}
	_, err := WriteEntries(context.Background(), store, overwrite)
	writeErr, ok := err.(*WriteError)
	if !ok || writeErr.Status != 409 || writeErr.Code != "confirmed_locked" {
		t.Fatalf("confirmed overwrite without consent must be rejected with 409 confirmed_locked, got %v", err)
	}

	overwrite.ConfirmOverwrite = true
	result, err := WriteEntries(context.Background(), store, overwrite)
	if err != nil {
		t.Fatalf("explicit confirmOverwrite overwrite: %v", err)
	}
	if len(result.Entries) != 1 || result.Entries[0].Content != "14 天内可退款" || result.Entries[0].Status != EntryStatusConfirmed {
		t.Fatalf("explicit overwrite result = %+v", result.Entries)
	}
}

func TestWriteEntriesArbitrateDecisionCodeAppliesNewRuleAndKeepsExisting(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)

	create := writeTestInput(WriteActionUpsert)
	create.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusConfirmed,
	}}
	if _, err := WriteEntries(context.Background(), store, create); err != nil {
		t.Fatalf("create confirmed: %v", err)
	}
	var revision int64 = 1
	for _, doc := range store.docs {
		if doc.Title == "业务规则" {
			revision = doc.Revision
		}
	}

	adopt := writeTestInput(WriteActionArbitrate)
	adopt.EntryID = "BR-001"
	adopt.BaseRevision = revision
	adopt.DecisionCode = DecisionAdoptNew
	adopt.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "14 天内可退款",
		Source: "MAT-002", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusConfirmed,
	}}
	result, err := WriteEntries(context.Background(), store, adopt)
	if err != nil {
		t.Fatalf("adopt_new arbitrate: %v", err)
	}
	if len(result.Entries) != 1 {
		t.Fatalf("adopt_new entries = %+v", result.Entries)
	}
	entry := result.Entries[0]
	if entry.Content != "14 天内可退款" || entry.Source != "MAT-002" || entry.Status != EntryStatusConfirmed ||
		entry.Arbitration != ArbitrationLabelAdoptNew || entry.ArbitratedAt == "" {
		t.Fatalf("adopt_new must apply incoming fields and record arbitration: %+v", entry)
	}
	if len(store.versions) == 0 {
		t.Fatal("arbitration must keep the previous value in doc version history")
	}

	for _, doc := range store.docs {
		if doc.Title == "业务规则" {
			revision = doc.Revision
		}
	}
	keep := writeTestInput(WriteActionArbitrate)
	keep.EntryID = "BR-001"
	keep.BaseRevision = revision
	keep.DecisionCode = DecisionKeepExisting
	keep.Entries = nil
	result, err = WriteEntries(context.Background(), store, keep)
	if err != nil {
		t.Fatalf("keep_existing arbitrate: %v", err)
	}
	entry = result.Entries[0]
	if entry.Content != "14 天内可退款" || entry.Source != "MAT-002" ||
		entry.Arbitration != ArbitrationLabelKeepExisting || entry.Status != EntryStatusConfirmed {
		t.Fatalf("keep_existing must not change business fields but record arbitration: %+v", entry)
	}

	bad := writeTestInput(WriteActionArbitrate)
	bad.EntryID = "BR-001"
	bad.BaseRevision = revision + 1
	bad.DecisionCode = "unknown"
	if _, err := WriteEntries(context.Background(), store, bad); err == nil {
		t.Fatal("unknown decisionCode must be rejected")
	}
}

func TestWriteEntriesSplitsKnowledgeDocAtThreshold(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)
	filler := strings.Repeat("述", SplitThresholdChars)
	for i := range store.docs {
		if store.docs[i].Title == "业务规则" {
			store.docs[i].Content = "# 业务规则\n\n" + filler + "\n"
			store.docs[i].VersionCount = 1
		}
	}
	input := writeTestInput(WriteActionUpsert)
	input.BaseRevision = 1
	input.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "新规则", Content: "内容", Source: "MAT-001",
		RelatedRequirements: []string{}, Status: EntryStatusPending,
	}}
	result, err := WriteEntries(context.Background(), store, input)
	if err != nil {
		t.Fatalf("split write: %v", err)
	}
	if len(result.Documents) != 1 || result.Documents[0].Title != "业务规则（2）" {
		t.Fatalf("expected split doc 业务规则（2）, got %+v", result.Documents)
	}
}

func TestWriteConfirmationSheetIsIdempotentInArchiveFolder(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)
	entry, err := RenderKnowledgeEntry(KnowledgeEntryInput{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{}, Status: EntryStatusConfirmed,
	})
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	for i := range store.docs {
		if store.docs[i].Title == "业务规则" {
			store.docs[i].Content = "# 业务规则\n\n" + entry
		}
	}
	input := ConfirmationSheetInput{
		WorkspaceID: util.MustParseUUID("00000000-0000-0000-0000-000000000001"),
		ProjectID:   util.MustParseUUID(sampleProjectID),
		ProjectName: "支付中台",
		Actor: WriteActor{
			Type: "member", ID: "00000000-0000-0000-0000-000000000099", Name: "张三", Human: true,
		},
		Now: time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC),
	}
	first, err := WriteConfirmationSheet(context.Background(), store, input)
	if err != nil {
		t.Fatalf("first sheet: %v", err)
	}
	if !first.Created || first.Doc.Title != "支付中台 调研确认单" {
		t.Fatalf("unexpected first sheet result: %+v", first)
	}
	archiveFolderID := pgtype.UUID{}
	for _, folder := range store.folders {
		if folder.Title == ArchiveFolderTitle {
			archiveFolderID = folder.ID
		}
	}
	foundInArchive := false
	for _, doc := range store.docs {
		if doc.Title == first.Doc.Title && doc.FolderID == archiveFolderID {
			foundInArchive = true
		}
	}
	if !foundInArchive {
		t.Fatal("confirmation sheet must land in 04 复盘归档")
	}
	second, err := WriteConfirmationSheet(context.Background(), store, input)
	if err != nil {
		t.Fatalf("second sheet: %v", err)
	}
	if second.Created || second.Updated {
		t.Fatalf("re-exporting unchanged sheet must be a no-op: %+v", second)
	}
}

func TestConfirmedEntriesPreserved(t *testing.T) {
	category, _ := KnowledgeCategoryForDocTitle("业务规则")
	old, err := RenderKnowledgeEntry(KnowledgeEntryInput{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{}, Status: EntryStatusConfirmed,
	})
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	changed, _ := RenderKnowledgeEntry(KnowledgeEntryInput{
		ID: "BR-001", Title: "退款规则", Content: "被覆盖",
		Source: "MAT-001", RelatedRequirements: []string{}, Status: EntryStatusConfirmed,
	})
	if ConfirmedEntriesPreserved(category.Title, old, changed) {
		t.Fatal("changing a confirmed entry must be rejected for non-humans")
	}
	if !ConfirmedEntriesPreserved(category.Title, old, old+"\n### BR-002 新条目\n- 标题：新条目\n- 内容：x\n- 来源：y\n- 关联需求：无\n- 状态：待确认\n") {
		t.Fatal("appending a pending entry must preserve confirmed entries")
	}
	if !ConfirmedEntriesPreserved("随手记", "old", "new") {
		t.Fatal("non-knowledge docs must pass")
	}
}

func currentRuleRevision(store *fakeStore) int64 {
	var revision int64 = 1
	for _, doc := range store.docs {
		if doc.Title == "业务规则" {
			revision = doc.Revision
		}
	}
	return revision
}

func TestWriteEntriesMarkConflictSetsConflictNoteAndClearsArbitration(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)

	create := writeTestInput(WriteActionUpsert)
	create.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	if _, err := WriteEntries(context.Background(), store, create); err != nil {
		t.Fatalf("create: %v", err)
	}

	mark := writeTestInput(WriteActionMarkConflict)
	mark.EntryID = "BR-001"
	mark.BaseRevision = currentRuleRevision(store)
	mark.Decision = "新来源称 14 天内可退款"
	result, err := WriteEntries(context.Background(), store, mark)
	if err != nil {
		t.Fatalf("mark_conflict: %v", err)
	}
	if len(result.Entries) != 1 {
		t.Fatalf("result entries = %+v", result.Entries)
	}
	entry := result.Entries[0]
	if entry.Conflict != "新来源称 14 天内可退款" || entry.Status != EntryStatusPending || entry.Arbitration != "" {
		t.Fatalf("mark_conflict must set conflict, keep status and clear arbitration: %+v", entry)
	}
	last := entry.ChangeLog[len(entry.ChangeLog)-1]
	if last.Action != "标记冲突" || !strings.Contains(last.Summary, "14 天内可退款") || last.Actor != "张三" || last.At != "2026-12-17T10:00:00Z" {
		t.Fatalf("mark_conflict change log = %+v", last)
	}

	same := writeTestInput(WriteActionMarkConflict)
	same.EntryID = "BR-001"
	same.BaseRevision = currentRuleRevision(store)
	same.Decision = "新来源称 14 天内可退款"
	result, err = WriteEntries(context.Background(), store, same)
	if err != nil {
		t.Fatalf("idempotent mark_conflict: %v", err)
	}
	if len(result.Entries) != 0 {
		t.Fatalf("repeating the same mark_conflict must not append a record: %+v", result.Entries)
	}

	empty := writeTestInput(WriteActionMarkConflict)
	empty.EntryID = "BR-001"
	empty.BaseRevision = currentRuleRevision(store)
	empty.Decision = "  "
	if _, err := WriteEntries(context.Background(), store, empty); err == nil {
		t.Fatal("mark_conflict without a note must be rejected")
	}

	machine := writeTestInput(WriteActionMarkConflict)
	machine.EntryID = "BR-001"
	machine.BaseRevision = currentRuleRevision(store)
	machine.Decision = "机器不能标记"
	machine.Actor = WriteActor{Type: "agent", ID: "agent-1", Human: false}
	_, err = WriteEntries(context.Background(), store, machine)
	writeErr, ok := err.(*WriteError)
	if !ok || writeErr.Status != 403 || writeErr.Code != "forbidden" {
		t.Fatalf("non-human mark_conflict must be 403 forbidden, got %v", err)
	}
	if writeErr.Message != "只有人可以标记冲突、确认、解除确认、废弃或裁决知识条目" {
		t.Fatalf("non-human mark_conflict message = %q", writeErr.Message)
	}
}

func TestWriteEntriesArbitrateDeferCustomerKeepsConflictAndStatus(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)

	create := writeTestInput(WriteActionUpsert)
	create.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	if _, err := WriteEntries(context.Background(), store, create); err != nil {
		t.Fatalf("create: %v", err)
	}

	mark := writeTestInput(WriteActionMarkConflict)
	mark.EntryID = "BR-001"
	mark.BaseRevision = currentRuleRevision(store)
	mark.Decision = "两份材料口径不一致"
	if _, err := WriteEntries(context.Background(), store, mark); err != nil {
		t.Fatalf("mark_conflict: %v", err)
	}

	defer_ := writeTestInput(WriteActionArbitrate)
	defer_.EntryID = "BR-001"
	defer_.BaseRevision = currentRuleRevision(store)
	defer_.DecisionCode = DecisionDeferCustomer
	result, err := WriteEntries(context.Background(), store, defer_)
	if err != nil {
		t.Fatalf("defer_customer: %v", err)
	}
	entry := result.Entries[0]
	if entry.Arbitration != ArbitrationLabelDeferCustomer || entry.ArbitratedAt == "" {
		t.Fatalf("defer_customer must record the arbitration: %+v", entry)
	}
	if entry.Conflict != "两份材料口径不一致" {
		t.Fatalf("defer_customer must keep the conflict note: %+v", entry)
	}
	if entry.Status != EntryStatusPending || entry.ConfirmedBy != "" {
		t.Fatalf("defer_customer must not confirm the entry: %+v", entry)
	}

	keep := writeTestInput(WriteActionArbitrate)
	keep.EntryID = "BR-001"
	keep.BaseRevision = currentRuleRevision(store)
	keep.DecisionCode = DecisionKeepExisting
	result, err = WriteEntries(context.Background(), store, keep)
	if err != nil {
		t.Fatalf("keep_existing: %v", err)
	}
	entry = result.Entries[0]
	if entry.Conflict != "" || entry.Status != EntryStatusConfirmed {
		t.Fatalf("keep_existing must clear the conflict and confirm the entry: %+v", entry)
	}
}

func TestConflictFieldRoundTripsThroughParseAndRender(t *testing.T) {
	entry := KnowledgeEntry{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
		Conflict: "新来源称 14 天内可退款",
	}
	rendered, err := RenderKnowledgeEntry(KnowledgeEntryInputFromEntry(entry))
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	if !strings.Contains(rendered, "- 冲突：新来源称 14 天内可退款") {
		t.Fatalf("rendered entry misses the conflict line:\n%s", rendered)
	}
	parsed := ParseKnowledgeDoc(KnowledgeCategory{Key: "business_rule", Prefix: "BR"}, "业务规则", rendered)
	if len(parsed.Entries) != 1 || parsed.Entries[0].Conflict != "新来源称 14 天内可退款" {
		t.Fatalf("parsed conflict = %+v", parsed.Entries)
	}
	if len(parsed.Entries[0].Issues) != 0 {
		t.Fatalf("unexpected issues: %+v", parsed.Entries[0].Issues)
	}

	long := KnowledgeEntry{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
		Conflict: strings.Repeat("冲", MaxConflictRunes+5),
	}
	renderedLong, err := RenderKnowledgeEntry(KnowledgeEntryInputFromEntry(long))
	if err != nil {
		t.Fatalf("render long: %v", err)
	}
	parsedLong := ParseKnowledgeDoc(KnowledgeCategory{Key: "business_rule", Prefix: "BR"}, "业务规则", renderedLong)
	if len(parsedLong.Entries) != 1 || len([]rune(parsedLong.Entries[0].Conflict)) != MaxConflictRunes {
		t.Fatalf("long conflict was not truncated to %d runes", MaxConflictRunes)
	}

	plain := KnowledgeEntry{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}
	renderedPlain, err := RenderKnowledgeEntry(KnowledgeEntryInputFromEntry(plain))
	if err != nil {
		t.Fatalf("render plain: %v", err)
	}
	if strings.Contains(renderedPlain, "- 冲突：") {
		t.Fatalf("an entry without a conflict must not render the conflict line:\n%s", renderedPlain)
	}
	parsedPlain := ParseKnowledgeDoc(KnowledgeCategory{Key: "business_rule", Prefix: "BR"}, "业务规则", renderedPlain)
	if parsedPlain.Entries[0].Conflict != "" || len(parsedPlain.Entries[0].Issues) != 0 {
		t.Fatalf("plain entry = %+v", parsedPlain.Entries[0])
	}
}
