package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// fakeKnowledgeStore mirrors the in-memory doc-tree store used by the
// knowledgebase package tests so CommitReviewDecision can exercise the real
// WriteEntries transaction path without PostgreSQL.
type fakeKnowledgeStore struct {
	workspaceID pgtype.UUID
	folders     []db.DocFolder
	docs        []db.Doc
	versions    []db.InsertDocVersionParams
	revisions   []db.InsertDocRevisionParams
	nextID      int
}

func newFakeKnowledgeStore(workspaceID pgtype.UUID) *fakeKnowledgeStore {
	return &fakeKnowledgeStore{workspaceID: workspaceID, nextID: 1000}
}

func (f *fakeKnowledgeStore) nextUUID() pgtype.UUID {
	f.nextID++
	return util.MustParseUUID(fmt.Sprintf("00000000-0000-0000-0000-%012d", f.nextID))
}

func (f *fakeKnowledgeStore) LockDocTree(context.Context, pgtype.UUID) error { return nil }

func (f *fakeKnowledgeStore) ListDocFolders(context.Context, pgtype.UUID) ([]db.DocFolder, error) {
	return append([]db.DocFolder(nil), f.folders...), nil
}

func (f *fakeKnowledgeStore) CreateDocFolder(_ context.Context, arg db.CreateDocFolderParams) (db.DocFolder, error) {
	folder := db.DocFolder{
		ID:            f.nextUUID(),
		WorkspaceID:   arg.WorkspaceID,
		ParentID:      arg.ParentID,
		Title:         arg.Title,
		CreatedByType: arg.CreatedByType,
		CreatedByID:   arg.CreatedByID,
	}
	f.folders = append(f.folders, folder)
	return folder, nil
}

func (f *fakeKnowledgeStore) ListDocs(context.Context, pgtype.UUID) ([]db.ListDocsRow, error) {
	rows := make([]db.ListDocsRow, 0, len(f.docs))
	for _, doc := range f.docs {
		rows = append(rows, db.ListDocsRow{
			ID:           doc.ID,
			WorkspaceID:  doc.WorkspaceID,
			FolderID:     doc.FolderID,
			Title:        doc.Title,
			Position:     doc.Position,
			Revision:     doc.Revision,
			VersionCount: doc.VersionCount,
		})
	}
	return rows, nil
}

func (f *fakeKnowledgeStore) GetDoc(_ context.Context, arg db.GetDocParams) (db.Doc, error) {
	for _, doc := range f.docs {
		if doc.ID == arg.ID && doc.WorkspaceID == arg.WorkspaceID {
			return doc, nil
		}
	}
	return db.Doc{}, fmt.Errorf("doc not found")
}

func (f *fakeKnowledgeStore) GetDocForUpdate(ctx context.Context, arg db.GetDocForUpdateParams) (db.Doc, error) {
	return f.GetDoc(ctx, db.GetDocParams{ID: arg.ID, WorkspaceID: arg.WorkspaceID})
}

func (f *fakeKnowledgeStore) UpdateDocContent(_ context.Context, arg db.UpdateDocContentParams) (db.Doc, error) {
	for i := range f.docs {
		if f.docs[i].ID == arg.ID && f.docs[i].WorkspaceID == arg.WorkspaceID {
			f.docs[i].Title = arg.Title
			f.docs[i].Content = arg.Content
			f.docs[i].Revision++
			f.docs[i].VersionCount = arg.VersionCount
			f.docs[i].UpdatedByType = arg.UpdatedByType
			f.docs[i].UpdatedByID = arg.UpdatedByID
			return f.docs[i], nil
		}
	}
	return db.Doc{}, fmt.Errorf("doc not found")
}

func (f *fakeKnowledgeStore) CreateDoc(_ context.Context, arg db.CreateDocParams) (db.Doc, error) {
	doc := db.Doc{
		ID:            f.nextUUID(),
		WorkspaceID:   arg.WorkspaceID,
		FolderID:      arg.FolderID,
		Title:         arg.Title,
		Content:       arg.Content,
		Revision:      1,
		VersionCount:  1,
		CreatedByType: arg.AuthorType,
		CreatedByID:   arg.AuthorID,
		UpdatedByType: arg.AuthorType,
		UpdatedByID:   arg.AuthorID,
	}
	f.docs = append(f.docs, doc)
	return doc, nil
}

func (f *fakeKnowledgeStore) InsertDocVersion(_ context.Context, arg db.InsertDocVersionParams) (db.DocVersion, error) {
	f.versions = append(f.versions, arg)
	return db.DocVersion{}, nil
}

func (f *fakeKnowledgeStore) InsertDocRevision(_ context.Context, arg db.InsertDocRevisionParams) error {
	f.revisions = append(f.revisions, arg)
	return nil
}

type fakeReviewTxKnowledgeStore struct {
	*fakeReviewStorage
	*fakeKnowledgeStore
}

func researchReviewExtractionBody(baseRevision int64, candidateID, fingerprint, proposalID, entryID string) map[string]any {
	return map[string]any{
		"baseRevision": baseRevision,
		"materialId":   "MAT-001",
		"candidates": []map[string]any{{
			"id": candidateID, "materialId": "MAT-001", "anchor": "p-01",
			"evidenceRef": "MAT-001#p-01", "quote": "原文", "category": "business_rule",
			"title": "规则" + candidateID, "content": "内容" + candidateID, "confidence": "高",
			"createdAt": "2026-12-26T15:00:00Z", "fingerprint": fingerprint,
		}},
		"proposals": []map[string]any{{
			"id":           proposalID,
			"target":       map[string]any{"kind": "update", "categoryKey": "business_rule", "entryId": entryID},
			"kind":         "update",
			"candidateIds": []string{candidateID},
			"sources": []map[string]any{{
				"materialId": "MAT-001",
				"quotes":     []map[string]any{{"quote": "原文", "evidenceRef": "MAT-001#p-01"}},
			}},
			"diff":     map[string]any{"added": []any{}, "removed": []any{}},
			"proposed": map[string]any{"title": "规则", "content": "内容", "keyPoints": []string{}, "details": "", "evidenceRefs": []string{"MAT-001#p-01"}},
			"status":   "待审核", "requiresReconfirm": false, "fingerprint": "pfp-" + proposalID,
		}},
		"counters": map[string]any{"candidate": 1, "proposal": 1},
	}
}

func TestCommitReviewDecisionDocConflictRollsBackAndRetrySucceeds(t *testing.T) {
	workspaceID, projectID := reviewTestUUIDs()
	knowledgeStore := newFakeKnowledgeStore(workspaceID)
	store := &fakeReviewTxKnowledgeStore{
		fakeReviewStorage:  newFakeReviewStorage(),
		fakeKnowledgeStore: knowledgeStore,
	}
	ctx := context.Background()
	actor := reviewTestActor()
	actorUUID, _ := util.ParseUUID(actor.ID)
	if _, err := knowledgebase.Ensure(ctx, knowledgeStore, knowledgebase.EnsureInput{
		WorkspaceID: workspaceID,
		ProjectID:   projectID,
		ProjectName: "项目",
		AuthorType:  "member",
		AuthorID:    actorUUID,
	}); err != nil {
		t.Fatalf("ensure knowledge base: %v", err)
	}
	docSnapshot := func(docID pgtype.UUID) db.Doc {
		doc, err := knowledgeStore.GetDoc(ctx, db.GetDocParams{ID: docID, WorkspaceID: workspaceID})
		if err != nil {
			t.Fatalf("get doc: %v", err)
		}
		return doc
	}
	var businessDocID pgtype.UUID
	for _, doc := range knowledgeStore.docs {
		if doc.Title == "业务规则" {
			businessDocID = doc.ID
		}
	}
	if !businessDocID.Valid {
		t.Fatal("business rule knowledge doc missing")
	}
	businessDoc := docSnapshot(businessDocID)
	if _, err := knowledgebase.WriteEntries(ctx, knowledgeStore, knowledgebase.WriteInput{
		WorkspaceID:  workspaceID,
		ProjectID:    projectID,
		ProjectName:  "项目",
		CategoryKey:  "business_rule",
		BaseRevision: businessDoc.Revision,
		Action:       knowledgebase.WriteActionUpsert,
		Entries: []knowledgebase.KnowledgeEntryInput{{
			ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
			Source: "MAT-001", RelatedRequirements: []string{}, Status: "待确认",
		}},
		Actor: knowledgebase.WriteActor{Type: "member", ID: actor.ID, Name: actor.Name, Human: true},
		Now:   reviewTestNow(),
	}); err != nil {
		t.Fatalf("seed BR-001: %v", err)
	}
	businessDoc = docSnapshot(businessDocID)
	docIDText := util.UUIDToString(businessDocID)
	rawExtraction, err := json.Marshal(researchReviewExtractionBody(0, "CF-001", "fp-cf-001", "CP-001", "BR-001"))
	if err != nil {
		t.Fatalf("marshal extraction: %v", err)
	}
	var extractionInput ExtractionInput
	if err := json.Unmarshal(rawExtraction, &extractionInput); err != nil {
		t.Fatalf("decode extraction: %v", err)
	}
	if _, _, err := CommitReviewExtraction(ctx, store, workspaceID, projectID, extractionInput, actor, reviewTestNow()); err != nil {
		t.Fatalf("seed review extraction: %v", err)
	}

	// A positive but stale document revision reaches WriteEntries' real 409
	// branch (baseRevision <= 0 would be rejected as a 400 missing value).
	staleRevision := businessDoc.Revision + 1
	staleBase := staleRevision
	decision := DecisionInput{
		BaseRevision: int64Ptr(1),
		ProposalID:   "CP-001",
		Action:       reviewActionAccepted,
		KnowledgeWrites: []ReviewKnowledgeWrite{{
			CategoryKey:  "business_rule",
			DocID:        docIDText,
			BaseRevision: &staleBase,
			Action:       knowledgebase.WriteActionUpsert,
			Entry: &knowledgebase.KnowledgeEntryInput{
				ID: "BR-001", Title: "退款规则", Content: "14 天内可退款",
				Source: "MAT-001", RelatedRequirements: []string{}, Status: "待确认",
			},
			Message: "审核接受建议 CP-001",
		}},
	}
	_, _, err = CommitReviewDecision(ctx, store, workspaceID, projectID, "项目", decision, actor, reviewTestNow())
	var writeErr *knowledgebase.WriteError
	if !errors.As(err, &writeErr) || writeErr.Status != 409 || writeErr.Code != "revision_conflict" ||
		writeErr.DocID != docIDText || writeErr.CurrentRevision != businessDoc.Revision {
		t.Fatalf("doc conflict error = %#v, want 409 revision_conflict doc=%s current=%d", err, docIDText, businessDoc.Revision)
	}
	unchanged, err := GetReviewDocument(ctx, store, workspaceID, projectID)
	if err != nil {
		t.Fatalf("get review doc after 409: %v", err)
	}
	if unchanged.Revision != 1 || len(unchanged.Store.Records) != 0 ||
		proposalByID(unchanged.Store, "CP-001").Status != reviewStatusPending {
		t.Fatalf("409 rollback changed review state: rev=%d records=%d proposals=%+v",
			unchanged.Revision, len(unchanged.Store.Records), unchanged.Store.Proposals)
	}
	afterConflict := docSnapshot(businessDocID)
	if afterConflict.Revision != businessDoc.Revision || afterConflict.Content != businessDoc.Content {
		t.Fatalf("409 rollback changed knowledge doc: revision %d -> %d", businessDoc.Revision, afterConflict.Revision)
	}

	// Retrying with the current document revision succeeds and persists both
	// the entry write and the review decision.
	currentBase := businessDoc.Revision
	decision.KnowledgeWrites[0].BaseRevision = &currentBase
	doc, record, err := CommitReviewDecision(ctx, store, workspaceID, projectID, "项目", decision, actor, reviewTestNow())
	if err != nil {
		t.Fatalf("retry with current revision: %v", err)
	}
	if doc.Revision != 2 || record.Action != reviewActionAccepted || record.EntryID != "BR-001" ||
		proposalByID(doc.Store, "CP-001").Status != reviewStatusAccepted {
		t.Fatalf("retry doc=%+v record=%+v", doc, record)
	}
	afterRetry := docSnapshot(businessDocID)
	if afterRetry.Revision != businessDoc.Revision+1 || !strings.Contains(afterRetry.Content, "14 天内可退款") {
		t.Fatalf("retry did not write entry: revision=%d content=%s", afterRetry.Revision, afterRetry.Content)
	}
}

func TestCommitReviewDecisionDeferCustomerFullChain(t *testing.T) {
	workspaceID, projectID := reviewTestUUIDs()
	knowledgeStore := newFakeKnowledgeStore(workspaceID)
	store := &fakeReviewTxKnowledgeStore{
		fakeReviewStorage:  newFakeReviewStorage(),
		fakeKnowledgeStore: knowledgeStore,
	}
	ctx := context.Background()
	actor := reviewTestActor()
	actorUUID, _ := util.ParseUUID(actor.ID)
	if _, err := knowledgebase.Ensure(ctx, knowledgeStore, knowledgebase.EnsureInput{
		WorkspaceID: workspaceID,
		ProjectID:   projectID,
		ProjectName: "项目",
		AuthorType:  "member",
		AuthorID:    actorUUID,
	}); err != nil {
		t.Fatalf("ensure knowledge base: %v", err)
	}
	docSnapshot := func(docID pgtype.UUID) db.Doc {
		doc, err := knowledgeStore.GetDoc(ctx, db.GetDocParams{ID: docID, WorkspaceID: workspaceID})
		if err != nil {
			t.Fatalf("get doc: %v", err)
		}
		return doc
	}
	var businessDocID, oqDocID pgtype.UUID
	for _, doc := range knowledgeStore.docs {
		switch doc.Title {
		case "业务规则":
			businessDocID = doc.ID
		case "待确认问题":
			oqDocID = doc.ID
		}
	}
	if !businessDocID.Valid || !oqDocID.Valid {
		t.Fatalf("knowledge docs missing: business=%v oq=%v", businessDocID.Valid, oqDocID.Valid)
	}
	businessDoc := docSnapshot(businessDocID)
	oqDoc := docSnapshot(oqDocID)
	if _, err := knowledgebase.WriteEntries(ctx, knowledgeStore, knowledgebase.WriteInput{
		WorkspaceID:  workspaceID,
		ProjectID:    projectID,
		ProjectName:  "项目",
		CategoryKey:  "business_rule",
		BaseRevision: businessDoc.Revision,
		Action:       knowledgebase.WriteActionUpsert,
		Entries: []knowledgebase.KnowledgeEntryInput{{
			ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
			Source: "MAT-001", RelatedRequirements: []string{}, Status: "待确认",
		}},
		Actor: knowledgebase.WriteActor{Type: "member", ID: actor.ID, Name: actor.Name, Human: true},
		Now:   reviewTestNow(),
	}); err != nil {
		t.Fatalf("seed BR-001: %v", err)
	}
	businessDoc = docSnapshot(businessDocID)
	oqDoc = docSnapshot(oqDocID)

	// Seed a pending conflict proposal for BR-001.
	extraction := researchReviewExtractionBody(0, "CF-001", "fp-cf-001", "CP-001", "BR-001")
	extraction["proposals"] = []map[string]any{{
		"id":           "CP-001",
		"target":       map[string]any{"kind": "update", "categoryKey": "business_rule", "entryId": "BR-001"},
		"kind":         "conflict",
		"candidateIds": []string{"CF-001"},
		"sources": []map[string]any{{
			"materialId": "MAT-001",
			"quotes":     []map[string]any{{"quote": "原文", "evidenceRef": "MAT-001#p-01"}},
		}},
		"diff":              map[string]any{"added": []any{}, "removed": []any{}},
		"proposed":          map[string]any{"title": "退款规则", "content": "14 天内可退款", "keyPoints": []string{}, "details": "", "evidenceRefs": []string{"MAT-001#p-01"}},
		"status":            "待审核",
		"requiresReconfirm": false,
		"fingerprint":       "pfp-001",
	}}
	rawExtraction, err := json.Marshal(extraction)
	if err != nil {
		t.Fatalf("marshal extraction: %v", err)
	}
	var extractionInput ExtractionInput
	if err := json.Unmarshal(rawExtraction, &extractionInput); err != nil {
		t.Fatalf("decode extraction: %v", err)
	}
	if _, _, err := CommitReviewExtraction(ctx, store, workspaceID, projectID, extractionInput, actor, reviewTestNow()); err != nil {
		t.Fatalf("seed review extraction: %v", err)
	}

	// Exact frontend defer_customer payload shape: the OQ write carries only
	// entry (no entries[]) and followUpEntryId matches entry.id.
	payload := fmt.Sprintf(`{
		"baseRevision": 1,
		"proposalId": "CP-001",
		"action": "arbitrated",
		"decisionCode": "defer_customer",
		"note": "等客户确认退款口径",
		"followUpEntryId": "OQ-002",
		"knowledgeWrites": [
			{
				"categoryKey": "business_rule",
				"docId": %q,
				"baseRevision": %d,
				"action": "arbitrate",
				"decisionCode": "defer_customer",
				"decision": "待客户确认",
				"entryId": "BR-001",
				"message": "裁决转待客户确认 BR-001"
			},
			{
				"categoryKey": "open_question",
				"docId": %q,
				"baseRevision": %d,
				"action": "upsert",
				"entry": {
					"id": "OQ-002",
					"title": "待客户确认：退款规则",
					"content": "冲突说明：新来源与现行页面口径不一致",
					"source": "MAT-001",
					"relatedRequirements": [],
					"status": "待确认",
					"evidenceRefs": ["MAT-001#p-01"]
				},
				"message": "裁决转待客户确认 BR-001"
			}
		]
	}`, util.UUIDToString(businessDocID), businessDoc.Revision, util.UUIDToString(oqDocID), oqDoc.Revision)
	var decision DecisionInput
	if err := json.Unmarshal([]byte(payload), &decision); err != nil {
		t.Fatalf("decode decision payload: %v", err)
	}

	doc, record, err := CommitReviewDecision(ctx, store, workspaceID, projectID, "项目", decision, actor, reviewTestNow())
	if err != nil {
		t.Fatalf("defer_customer full chain: %v", err)
	}
	if doc.Revision != 2 || record.Action != reviewActionArbitrated || record.DecisionCode != reviewDecisionDeferCustomer ||
		record.FollowUpEntryID != "OQ-002" || record.EntryID != "BR-001" {
		t.Fatalf("doc=%+v record=%+v", doc, record)
	}
	if len(doc.Store.DecidedFingerprints) != 0 {
		t.Fatalf("defer_customer must not mark candidates decided: %+v", doc.Store.DecidedFingerprints)
	}
	if proposalByID(doc.Store, "CP-001").Status != reviewStatusMarkedConflict {
		t.Fatalf("proposal status = %s", proposalByID(doc.Store, "CP-001").Status)
	}
	if got := docSnapshot(oqDocID); !strings.Contains(got.Content, "OQ-002") || !strings.Contains(got.Content, "待客户确认：退款规则") {
		t.Fatalf("OQ entry not persisted in open_question doc:\n%s", got.Content)
	}
	if got := docSnapshot(businessDocID); !strings.Contains(got.Content, "待客户确认") {
		t.Fatalf("BR-001 arbitration not persisted:\n%s", got.Content)
	}

	// A pending CP-002 is used to verify pre-write rejection cases.
	second := researchReviewExtractionBody(2, "CF-002", "fp-cf-002", "CP-002", "BR-001")
	var secondInput ExtractionInput
	rawSecond, _ := json.Marshal(second)
	if err := json.Unmarshal(rawSecond, &secondInput); err != nil {
		t.Fatalf("decode second extraction: %v", err)
	}
	if _, _, err := CommitReviewExtraction(ctx, store, workspaceID, projectID, secondInput, actor, reviewTestNow()); err != nil {
		t.Fatalf("seed CP-002: %v", err)
	}
	missingOQ := DecisionInput{
		BaseRevision:    int64Ptr(3),
		ProposalID:      "CP-002",
		Action:          reviewActionArbitrated,
		DecisionCode:    reviewDecisionDeferCustomer,
		Note:            "等客户确认",
		FollowUpEntryID: "OQ-003",
		KnowledgeWrites: []ReviewKnowledgeWrite{{
			CategoryKey: "business_rule", BaseRevision: int64Ptr(1), Action: "arbitrate",
			DecisionCode: "defer_customer", Decision: "待客户确认", EntryID: "BR-001",
		}},
	}
	var validation *ReviewValidationError
	if _, _, err := CommitReviewDecision(ctx, store, workspaceID, projectID, "项目", missingOQ, actor, reviewTestNow()); !errors.As(err, &validation) {
		t.Fatalf("missing OQ write error = %v, want validation", err)
	}
	mismatch := missingOQ
	mismatch.FollowUpEntryID = "OQ-003"
	mismatch.KnowledgeWrites = append(mismatch.KnowledgeWrites, ReviewKnowledgeWrite{
		CategoryKey: "open_question", BaseRevision: int64Ptr(1), Action: "upsert",
		Entry: &knowledgebase.KnowledgeEntryInput{ID: "OQ-002", Title: "待客户确认：退款规则"},
	})
	if _, _, err := CommitReviewDecision(ctx, store, workspaceID, projectID, "项目", mismatch, actor, reviewTestNow()); !errors.As(err, &validation) {
		t.Fatalf("mismatched follow-up id error = %v, want validation", err)
	}
	current, err := GetReviewDocument(ctx, store, workspaceID, projectID)
	if err != nil {
		t.Fatalf("get review doc after rejections: %v", err)
	}
	if current.Revision != 3 || len(current.Store.Records) != 1 ||
		proposalByID(current.Store, "CP-002").Status != reviewStatusPending {
		t.Fatalf("rejected inputs mutated state: rev=%d records=%d proposals=%+v", current.Revision, len(current.Store.Records), current.Store.Proposals)
	}
}
