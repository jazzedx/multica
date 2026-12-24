package knowledgebase

import (
	"context"
	"testing"
)

func TestLoadChangesComparesEntryAgainstPreviousDocVersion(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)

	add := writeTestInput(WriteActionUpsert)
	add.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	if _, err := WriteEntries(context.Background(), store, add); err != nil {
		t.Fatalf("upsert new entry: %v", err)
	}
	changes, err := LoadChanges(context.Background(), store, store.workspaceID, sampleProjectID, "支付中台")
	if err != nil {
		t.Fatalf("load changes after add: %v", err)
	}
	record, found := changes.Entries["BR-001"]
	if !found || record.Change != "added" {
		t.Fatalf("new entry must come from revision history as added: %+v", changes.Entries)
	}
	if record.Previous != nil {
		t.Fatalf("added entry must not carry a previous snapshot: %+v", record.Previous)
	}

	var ruleRevision int64
	for _, doc := range store.docs {
		if doc.Title == "业务规则" {
			ruleRevision = doc.Revision
		}
	}
	revise := writeTestInput(WriteActionUpsert)
	revise.BaseRevision = ruleRevision
	revise.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "8 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	if _, err := WriteEntries(context.Background(), store, revise); err != nil {
		t.Fatalf("revise entry: %v", err)
	}
	changes, err = LoadChanges(context.Background(), store, store.workspaceID, sampleProjectID, "支付中台")
	if err != nil {
		t.Fatalf("load changes after revise: %v", err)
	}
	record, found = changes.Entries["BR-001"]
	if !found || record.Change != "revised" {
		t.Fatalf("revised entry must be reported from the previous version: %+v", changes.Entries)
	}
	if record.Previous == nil || record.Previous.Content != "7 天内可退款" || record.Previous.Title != "退款规则" {
		t.Fatalf("revised entry must carry the previous-version snapshot: %+v", record.Previous)
	}
	hasContent := false
	for _, field := range record.ChangedFields {
		if field == "content" {
			hasContent = true
		}
	}
	if !hasContent {
		t.Fatalf("changed fields must include content: %+v", record.ChangedFields)
	}
}

func TestLoadChangesReportsConflictSignalForNonDeprecatedEntries(t *testing.T) {
	store := newFakeStore()
	_ = testRuleDoc(t, store)

	add := writeTestInput(WriteActionUpsert)
	add.Entries = []KnowledgeEntryInput{{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}, {
		ID: "BR-002", Title: "改期规则", Content: "7 天内可改期",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusPending,
	}}
	if _, err := WriteEntries(context.Background(), store, add); err != nil {
		t.Fatalf("upsert: %v", err)
	}
	changes, err := LoadChanges(context.Background(), store, store.workspaceID, sampleProjectID, "支付中台")
	if err != nil {
		t.Fatalf("load changes: %v", err)
	}
	if changes.Entries["BR-001"].Conflict || changes.Entries["BR-001"].ConflictReason != "" {
		t.Fatalf("entry without a conflict note must not carry the signal: %+v", changes.Entries["BR-001"])
	}

	mark := writeTestInput(WriteActionMarkConflict)
	mark.EntryID = "BR-001"
	mark.BaseRevision = currentRuleRevision(store)
	mark.Decision = "新来源称 14 天内可退款"
	if _, err := WriteEntries(context.Background(), store, mark); err != nil {
		t.Fatalf("mark_conflict: %v", err)
	}
	changes, err = LoadChanges(context.Background(), store, store.workspaceID, sampleProjectID, "支付中台")
	if err != nil {
		t.Fatalf("load changes after mark: %v", err)
	}
	record := changes.Entries["BR-001"]
	if !record.Conflict || record.ConflictReason != "新来源称 14 天内可退款" {
		t.Fatalf("conflict signal = %+v, want conflict true with reason", record)
	}
	hasConflict := false
	for _, field := range record.ChangedFields {
		if field == "conflict" {
			hasConflict = true
		}
	}
	if !hasConflict {
		t.Fatalf("changed fields must include conflict: %+v", record.ChangedFields)
	}

	deprecate := writeTestInput(WriteActionDeprecate)
	deprecate.EntryID = "BR-001"
	deprecate.BaseRevision = currentRuleRevision(store)
	if _, err := WriteEntries(context.Background(), store, deprecate); err != nil {
		t.Fatalf("deprecate: %v", err)
	}
	changes, err = LoadChanges(context.Background(), store, store.workspaceID, sampleProjectID, "支付中台")
	if err != nil {
		t.Fatalf("load changes after deprecate: %v", err)
	}
	if changes.Entries["BR-001"].Conflict {
		t.Fatalf("deprecated entry must not carry the conflict signal: %+v", changes.Entries["BR-001"])
	}
}
