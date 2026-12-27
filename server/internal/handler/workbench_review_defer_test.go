package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestResearchReviewDeferCustomerCreatesOpenQuestion(t *testing.T) {
	projectID := newDeliveryProject(t, "research review defer project", nil, "workspace")
	catalog := ensureResearchReviewKnowledge(t, projectID)
	var businessDocID, oqDocID string
	var businessRevision, oqRevision int64
	for _, category := range catalog.Knowledge {
		if len(category.Documents) == 0 {
			continue
		}
		switch category.Key {
		case "business_rule":
			businessDocID = category.Documents[0].ID
			businessRevision = category.Documents[0].Revision
		case "open_question":
			oqDocID = category.Documents[0].ID
			oqRevision = category.Documents[0].Revision
		}
	}
	if businessDocID == "" || oqDocID == "" {
		t.Fatal("business_rule or open_question doc missing")
	}
	writeReq := withURLParam(asUser(newRequest(http.MethodPost, "/api/workbench/knowledge-entries", map[string]any{
		"projectId":    projectID,
		"categoryKey":  "business_rule",
		"docId":        businessDocID,
		"baseRevision": businessRevision,
		"action":       "upsert",
		"entry": map[string]any{
			"id": "BR-001", "title": "退款规则", "content": "7 天内可退款",
			"source": "MAT-001", "relatedRequirements": []string{}, "status": "待确认",
		},
		"message": "seed BR-001",
	}), testUserID), "id", projectID)
	testutil.Call(t, testHandler.WorkbenchKnowledgeEntries, writeReq).Want(http.StatusOK)

	wsUUID := parseUUID(testWorkspaceID)
	refreshed, err := knowledgebase.LoadCatalog(context.Background(), testHandler.Queries, wsUUID, projectID, "research review defer project")
	if err != nil {
		t.Fatalf("reload catalog: %v", err)
	}
	for _, category := range refreshed.Knowledge {
		if len(category.Documents) == 0 {
			continue
		}
		switch category.Key {
		case "business_rule":
			businessRevision = category.Documents[0].Revision
		case "open_question":
			oqRevision = category.Documents[0].Revision
		}
	}

	researchReviewCall(t, testUserID, http.MethodPost, projectID, "/extractions",
		researchReviewExtractionBody(0, "CF-001", "fp-1", "CP-001", "BR-001")).Want(http.StatusOK)
	decision := map[string]any{
		"baseRevision":    1,
		"proposalId":      "CP-001",
		"action":          "arbitrated",
		"decisionCode":    "defer_customer",
		"note":            "等客户确认退款口径",
		"followUpEntryId": "OQ-002",
		"knowledgeWrites": []map[string]any{
			{
				"categoryKey":  "business_rule",
				"docId":        businessDocID,
				"baseRevision": businessRevision,
				"action":       "arbitrate",
				"decisionCode": "defer_customer",
				"decision":     "待客户确认",
				"entryId":      "BR-001",
				"message":      "裁决转待客户确认 BR-001",
			},
			{
				"categoryKey":  "open_question",
				"docId":        oqDocID,
				"baseRevision": oqRevision,
				"action":       "upsert",
				"entry": map[string]any{
					"id": "OQ-002", "title": "待客户确认：退款规则", "content": "冲突说明",
					"source": "MAT-001", "relatedRequirements": []string{}, "status": "待确认",
				},
				"message": "裁决转待客户确认 BR-001",
			},
		},
	}
	req := withURLParam(asUser(newRequest(http.MethodPost, "/api/projects/"+projectID+"/research-review/decisions", decision), testUserID), "id", projectID)
	doc := testutil.Decode[researchReviewResponse](t, testHandler.CommitResearchReviewDecision, req, http.StatusOK)
	if doc.Revision != 2 || doc.Record == nil || doc.Record.FollowUpEntryID != "OQ-002" ||
		doc.Record.DecisionCode != "defer_customer" || doc.Record.Action != "arbitrated" {
		t.Fatalf("defer decision = %+v", doc)
	}
	if len(doc.Store.DecidedFingerprints) != 0 {
		t.Fatalf("defer_customer must keep candidates pending: %+v", doc.Store.DecidedFingerprints)
	}
	after, err := knowledgebase.LoadCatalog(context.Background(), testHandler.Queries, wsUUID, projectID, "research review defer project")
	if err != nil {
		t.Fatalf("reload catalog after defer: %v", err)
	}
	foundOQ := false
	for _, category := range after.Knowledge {
		for _, entry := range category.Entries {
			if entry.ID == "OQ-002" && entry.Status == "待确认" {
				foundOQ = true
			}
		}
	}
	if !foundOQ {
		t.Fatal("defer_customer did not persist OQ-002 in the open_question doc")
	}

	// Missing OQ write returns 400 and leaves the queue unchanged; seed CP-002.
	researchReviewCall(t, testUserID, http.MethodPost, projectID, "/extractions",
		researchReviewExtractionBody(2, "CF-002", "fp-2", "CP-002", "BR-001")).Want(http.StatusOK)
	invalid := withURLParam(asUser(newRequest(http.MethodPost, "/api/projects/"+projectID+"/research-review/decisions", map[string]any{
		"baseRevision":    3,
		"proposalId":      "CP-002",
		"action":          "arbitrated",
		"decisionCode":    "defer_customer",
		"note":            "等客户确认",
		"followUpEntryId": "OQ-003",
		"knowledgeWrites": []map[string]any{{
			"categoryKey": "business_rule", "docId": businessDocID, "baseRevision": businessRevision,
			"action": "arbitrate", "decisionCode": "defer_customer", "decision": "待客户确认",
			"entryId": "BR-001", "message": "missing OQ",
		}},
	}), testUserID), "id", projectID)
	testutil.Call(t, testHandler.CommitResearchReviewDecision, invalid).Want(http.StatusBadRequest)
	unchanged := testutil.Decode[researchReviewResponse](t, testHandler.GetResearchReview,
		withURLParam(asUser(newRequest(http.MethodGet, "/api/projects/"+projectID+"/research-review", nil), testUserID), "id", projectID), http.StatusOK)
	if unchanged.Revision != 3 || len(unchanged.Store.Records) != 1 {
		t.Fatalf("invalid defer changed state: %+v", unchanged)
	}
}
