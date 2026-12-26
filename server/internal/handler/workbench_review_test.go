package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func researchReviewCall(t *testing.T, userID, method, projectID, suffix string, body any) *testutil.Response {
	t.Helper()
	path := "/api/projects/" + projectID + "/research-review" + suffix
	req := withURLParam(asUser(newRequest(method, path, body), userID), "id", projectID)
	switch suffix {
	case "":
		if method == http.MethodGet {
			return testutil.Call(t, testHandler.GetResearchReview, req)
		}
	case "/extractions":
		return testutil.Call(t, testHandler.CommitResearchReviewExtraction, req)
	case "/decisions":
		return testutil.Call(t, testHandler.CommitResearchReviewDecision, req)
	case "/legacy-import":
		return testutil.Call(t, testHandler.ImportLegacyResearchReview, req)
	}
	t.Fatalf("unsupported review call %s %s", method, suffix)
	return nil
}

func ensureResearchReviewKnowledge(t *testing.T, projectID string) *knowledgebase.Catalog {
	t.Helper()
	req := withURLParam(newRequest(http.MethodPost, "/api/projects/"+projectID+"/knowledge-base", nil), "id", projectID)
	testutil.Call(t, testHandler.EnsureProjectKnowledgeBase, req).Want(http.StatusOK)
	wsUUID := parseUUID(testWorkspaceID)
	catalog, err := knowledgebase.LoadCatalog(context.Background(), testHandler.Queries, wsUUID, projectID, "research review project")
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	return catalog
}

func researchReviewExtractionBody(baseRevision int64, candidateID, fingerprint, proposalID string, entryID string) map[string]any {
	return map[string]any{
		"baseRevision": baseRevision,
		"materialId":   "MAT-001",
		"candidates": []map[string]any{{
			"id":          candidateID,
			"materialId":  "MAT-001",
			"anchor":      "p-01",
			"evidenceRef": "MAT-001#p-01",
			"quote":       "原文",
			"category":    "business_rule",
			"title":       "规则" + candidateID,
			"content":     "内容" + candidateID,
			"confidence":  "高",
			"createdAt":   "2026-12-26T15:00:00Z",
			"fingerprint": fingerprint,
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
			"diff":              map[string]any{"added": []any{}, "removed": []any{}},
			"proposed":          map[string]any{"title": "规则", "content": "内容", "keyPoints": []string{}, "details": "", "evidenceRefs": []string{"MAT-001#p-01"}},
			"status":            "待审核",
			"requiresReconfirm": false,
			"fingerprint":       "pfp-" + proposalID,
		}},
		"counters": map[string]any{"candidate": 1, "proposal": 1},
	}
}

func TestResearchReviewCrossMemberPersistenceAndConflicts(t *testing.T) {
	projectID := newDeliveryProject(t, "research review project", nil, "workspace")
	memberB := newDeliveryMember(t, "member")
	ctx := context.Background()

	// Empty project answers revision 0 without creating a row.
	empty := testutil.Decode[researchReviewResponse](t, testHandler.GetResearchReview,
		withURLParam(asUser(newRequest(http.MethodGet, "/api/projects/"+projectID+"/research-review", nil), testUserID), "id", projectID), http.StatusOK)
	if empty.Revision != 0 || len(empty.Store.Candidates) != 0 {
		t.Fatalf("empty review = %+v", empty)
	}

	body := researchReviewExtractionBody(0, "CF-001", "fp-cf-001", "CP-001", "BR-001")
	req := withURLParam(asUser(newRequest(http.MethodPost, "/api/projects/"+projectID+"/research-review/extractions", body), testUserID), "id", projectID)
	extracted := testutil.Decode[researchReviewResponse](t, testHandler.CommitResearchReviewExtraction, req, http.StatusOK)
	if extracted.Revision != 1 || extracted.Applied == nil || extracted.Applied.Candidates != 1 || extracted.Applied.Proposals != 1 {
		t.Fatalf("extraction = %+v", extracted)
	}

	// A different member sees the same persisted queue.
	seen := testutil.Decode[researchReviewResponse](t, testHandler.GetResearchReview,
		withURLParam(asUser(newRequest(http.MethodGet, "/api/projects/"+projectID+"/research-review", nil), memberB), "id", projectID), http.StatusOK)
	if seen.Revision != 1 || len(seen.Store.Candidates) != 1 || len(seen.Store.Proposals) != 1 || seen.Store.Proposals[0].ID != "CP-001" {
		t.Fatalf("member B review = %+v", seen)
	}

	// Rejecting with a stale revision is a 409 and changes nothing.
	stale := researchReviewCall(t, memberB, http.MethodPost, projectID, "/decisions", map[string]any{
		"baseRevision": 0, "proposalId": "CP-001", "action": "rejected", "knowledgeWrites": []any{},
	})
	stale.Want(http.StatusConflict)

	// The other member decides with the current revision; the decision is
	// attributed to that member and persisted for everyone.
	decided := testutil.Decode[researchReviewResponse](t, testHandler.CommitResearchReviewDecision,
		withURLParam(asUser(newRequest(http.MethodPost, "/api/projects/"+projectID+"/research-review/decisions", map[string]any{
			"baseRevision": 1, "proposalId": "CP-001", "action": "rejected", "note": "证据不足", "knowledgeWrites": []any{},
		}), memberB), "id", projectID), http.StatusOK)
	if decided.Revision != 2 || decided.Record == nil || decided.Record.Action != "rejected" || decided.Record.Note != "证据不足" {
		t.Fatalf("decision = %+v", decided)
	}
	if len(decided.Store.Records) != 1 || decided.Store.Proposals[0].Status != "已驳回" {
		t.Fatalf("decided store = %+v", decided.Store)
	}

	// A machine credential may read but never write.
	reqMachine := withURLParam(asUser(newRequest(http.MethodPost, "/api/projects/"+projectID+"/research-review/extractions", body), testUserID), "id", projectID)
	reqMachine.Header.Set("X-Actor-Source", "task_token")
	testutil.Call(t, testHandler.CommitResearchReviewExtraction, reqMachine).Want(http.StatusForbidden)
	reqMachineRead := withURLParam(asUser(newRequest(http.MethodGet, "/api/projects/"+projectID+"/research-review", nil), testUserID), "id", projectID)
	reqMachineRead.Header.Set("X-Actor-Source", "task_token")
	testutil.Call(t, testHandler.GetResearchReview, reqMachineRead).Want(http.StatusOK)

	var rows int
	if err := testPool.QueryRow(ctx, `SELECT count(*) FROM project_research_review WHERE project_id = $1`, projectID).Scan(&rows); err != nil {
		t.Fatalf("count rows: %v", err)
	}
	if rows != 1 {
		t.Fatalf("review rows = %d, want 1", rows)
	}
}

func TestResearchReviewDecisionWritesKnowledgeAndRollsBackOn409(t *testing.T) {
	projectID := newDeliveryProject(t, "research review project", nil, "workspace")
	catalog := ensureResearchReviewKnowledge(t, projectID)
	var docID string
	for _, category := range catalog.Knowledge {
		if category.Key == "business_rule" && len(category.Documents) > 0 {
			docID = category.Documents[0].ID
		}
	}
	if docID == "" {
		t.Fatal("business_rule knowledge doc missing")
	}
	docRevision := int64(0)
	for _, category := range catalog.Knowledge {
		if category.Key == "business_rule" {
			docRevision = category.Documents[0].Revision
		}
	}
	writeReq := withURLParam(asUser(newRequest(http.MethodPost, "/api/workbench/knowledge-entries", map[string]any{
		"projectId":    projectID,
		"categoryKey":  "business_rule",
		"docId":        docID,
		"baseRevision": docRevision,
		"action":       "upsert",
		"entry": map[string]any{
			"id": "BR-001", "title": "退款规则", "content": "7 天内可退款",
			"source": "MAT-001", "relatedRequirements": []string{}, "status": "待确认",
		},
		"message": "seed BR-001",
	}), testUserID), "id", projectID)
	testutil.Call(t, testHandler.WorkbenchKnowledgeEntries, writeReq).Want(http.StatusOK)

	wsUUID := parseUUID(testWorkspaceID)
	refreshed, err := knowledgebase.LoadCatalog(context.Background(), testHandler.Queries, wsUUID, projectID, "research review project")
	if err != nil {
		t.Fatalf("reload catalog: %v", err)
	}
	entryDocRevision := int64(0)
	for _, category := range refreshed.Knowledge {
		if category.Key == "business_rule" {
			entryDocRevision = category.Documents[0].Revision
		}
	}

	// Seed CP-001 targeting the existing BR-001 entry.
	extraction := researchReviewCall(t, testUserID, http.MethodPost, projectID, "/extractions",
		researchReviewExtractionBody(0, "CF-001", "fp-1", "CP-001", "BR-001"))
	extraction.Want(http.StatusOK)

	markConflict := testutil.Decode[researchReviewResponse](t, testHandler.CommitResearchReviewDecision,
		withURLParam(asUser(newRequest(http.MethodPost, "/api/projects/"+projectID+"/research-review/decisions", map[string]any{
			"baseRevision": 1,
			"proposalId":   "CP-001",
			"action":       "marked_conflict",
			"note":         "冲突原因",
			"knowledgeWrites": []map[string]any{{
				"categoryKey":  "business_rule",
				"docId":        docID,
				"baseRevision": entryDocRevision,
				"action":       "mark_conflict",
				"entryId":      "BR-001",
				"decision":     "冲突原因",
				"message":      "标记冲突 BR-001",
			}},
		}), testUserID), "id", projectID), http.StatusOK)
	if markConflict.Revision != 2 || markConflict.Record == nil || markConflict.Record.EntryID != "BR-001" {
		t.Fatalf("mark conflict = %+v", markConflict)
	}
	afterMark, err := knowledgebase.LoadCatalog(context.Background(), testHandler.Queries, wsUUID, projectID, "research review project")
	if err != nil {
		t.Fatalf("reload catalog after mark: %v", err)
	}
	for _, category := range afterMark.Knowledge {
		for _, entry := range category.Entries {
			if entry.ID != "BR-001" {
				continue
			}
			if entry.Conflict == "" || entry.Status == "已确认" {
				t.Fatalf("mark_conflict write did not persist on entry: %+v", entry)
			}
		}
	}

	// Seed CP-002, then submit an accept against a stale knowledge doc
	// revision: the decision must roll back whole, leaving CP-002 pending.
	researchReviewCall(t, testUserID, http.MethodPost, projectID, "/extractions",
		researchReviewExtractionBody(2, "CF-002", "fp-2", "CP-002", "BR-001")).Want(http.StatusOK)
	rollback := researchReviewCall(t, testUserID, http.MethodPost, projectID, "/decisions", map[string]any{
		"baseRevision": 3,
		"proposalId":   "CP-002",
		"action":       "accepted",
		"knowledgeWrites": []map[string]any{{
			"categoryKey":  "business_rule",
			"docId":        docID,
			"baseRevision": 0,
			"action":       "upsert",
			"entry": map[string]any{
				"id": "BR-001", "title": "退款规则", "content": "14 天内可退款",
				"source": "MAT-001", "relatedRequirements": []string{}, "status": "待确认",
			},
			"message": "审核接受建议 CP-002",
		}},
	})
	rollback.Want(http.StatusConflict)
	rolledBack := testutil.Decode[researchReviewResponse](t, testHandler.GetResearchReview,
		withURLParam(asUser(newRequest(http.MethodGet, "/api/projects/"+projectID+"/research-review", nil), testUserID), "id", projectID), http.StatusOK)
	if rolledBack.Revision != 3 || len(rolledBack.Store.Records) != 1 {
		t.Fatalf("rollback changed review state: %+v", rolledBack)
	}
	for _, proposal := range rolledBack.Store.Proposals {
		if proposal.ID == "CP-002" && proposal.Status != "待审核" {
			t.Fatalf("CP-002 status = %s, want 待审核 after rollback", proposal.Status)
		}
	}
	// Legacy import is idempotent and stored in the same row.
	legacy := map[string]any{
		"baseRevision": 3,
		"store": map[string]any{
			"version":             1,
			"candidates":          []any{},
			"proposals":           []any{},
			"records":             []any{},
			"decidedFingerprints": []string{"legacy-fp"},
			"counters":            map[string]any{"candidate": 0, "proposal": 0, "record": 0},
		},
	}
	imported := testutil.Decode[researchReviewResponse](t, testHandler.ImportLegacyResearchReview,
		withURLParam(asUser(newRequest(http.MethodPost, "/api/projects/"+projectID+"/research-review/legacy-import", legacy), testUserID), "id", projectID), http.StatusOK)
	if imported.Imported == nil || len(imported.Store.DecidedFingerprints) != 1 {
		t.Fatalf("legacy import = %+v", imported)
	}

	// Deleting the project removes its review row in the same transaction.
	testutil.Call(t, testHandler.DeleteProject,
		withURLParam(newRequest(http.MethodDelete, "/api/projects/"+projectID, nil), "id", projectID)).Want(http.StatusNoContent)
	var remaining int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM project_research_review WHERE project_id = $1`, projectID).Scan(&remaining); err != nil {
		t.Fatalf("count review rows: %v", err)
	}
	if remaining != 0 {
		t.Fatalf("project_research_review rows = %d after delete, want 0", remaining)
	}
}
