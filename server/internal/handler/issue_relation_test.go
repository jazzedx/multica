package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/llm"
)

func relationTestIssue(t *testing.T, body map[string]any) IssueResponse {
	t.Helper()
	return blockerTestIssue(t, body)
}

func listIssueRelations(t *testing.T, issueID string) []IssueRelationResponse {
	t.Helper()
	var out struct {
		Relations []IssueRelationResponse `json:"relations"`
	}
	req := withURLParam(newRequest("GET", "/api/issues/"+issueID+"/relations", nil), "id", issueID)
	testutil.Call(t, testHandler.ListIssueRelations, req).Want(http.StatusOK).JSON(&out)
	return out.Relations
}

func TestIssueRelationCreateWithIssueAndDelete(t *testing.T) {
	target := relationTestIssue(t, map[string]any{"title": "登录后页面空白 刷新才恢复"})
	created := relationTestIssue(t, map[string]any{
		"title": "登录跳转白屏",
		"relations": []map[string]any{
			{"issue_id": target.ID, "relation_type": "duplicate", "reason": "标题语义一致，均提到登录后页面空白", "source": "suggestion"},
		},
	})
	rels := listIssueRelations(t, created.ID)
	if len(rels) != 1 {
		t.Fatalf("expected 1 relation, got %d", len(rels))
	}
	rel := rels[0]
	if rel.RelationType != "duplicate" || rel.Source != "suggestion" || rel.Target.ID != target.ID {
		t.Fatalf("unexpected relation: %+v", rel)
	}
	if !strings.Contains(rel.Reason, "登录") {
		t.Fatalf("reason lost: %q", rel.Reason)
	}
	// Delete removes the relation; the issue itself stays.
	req := withURLParams(newRequest("DELETE", "/api/issues/"+created.ID+"/relations/"+rel.ID, nil), "id", created.ID, "relationId", rel.ID)
	testutil.Call(t, testHandler.DeleteIssueRelation, req).Want(http.StatusNoContent)
	if rels := listIssueRelations(t, created.ID); len(rels) != 0 {
		t.Fatalf("relation not removed: %+v", rels)
	}
	// Deleting again answers 404.
	req = withURLParams(newRequest("DELETE", "/api/issues/"+created.ID+"/relations/"+rel.ID, nil), "id", created.ID, "relationId", rel.ID)
	testutil.Call(t, testHandler.DeleteIssueRelation, req).Want(http.StatusNotFound)
}

func TestIssueRelationWeakAndSourceValidation(t *testing.T) {
	target := relationTestIssue(t, map[string]any{"title": "弱相关目标"})
	// weak cannot be persisted on create.
	testutil.Call(t, testHandler.CreateIssue, newRequest("POST", "/api/issues?workspace_id="+testWorkspaceID, map[string]any{
		"title": "弱关联创建",
		"relations": []map[string]any{
			{"issue_id": target.ID, "relation_type": "weak", "reason": "x", "source": "suggestion"},
		},
	})).Want(http.StatusBadRequest)
	// invalid source rejected.
	testutil.Call(t, testHandler.CreateIssue, newRequest("POST", "/api/issues?workspace_id="+testWorkspaceID, map[string]any{
		"title": "非法来源创建",
		"relations": []map[string]any{
			{"issue_id": target.ID, "relation_type": "related", "reason": "x", "source": "robot"},
		},
	})).Want(http.StatusBadRequest)
}

func TestIssueRelationParentAndDependencyMirrorEdges(t *testing.T) {
	parent := relationTestIssue(t, map[string]any{"title": "父任务镜像"})
	child := relationTestIssue(t, map[string]any{
		"title": "子任务镜像",
		"relations": []map[string]any{
			{"issue_id": parent.ID, "relation_type": "parent", "reason": "同属登录模块", "source": "manual"},
		},
	})
	var parentID string
	dbfx.QueryRow(t, "SELECT COALESCE(parent_issue_id::text,'') FROM issue WHERE id=$1", child.ID).Scan(&parentID)
	if parentID != parent.ID {
		t.Fatalf("parent edge not mirrored: %q", parentID)
	}
	blocker := relationTestIssue(t, map[string]any{"title": "前置依赖目标"})
	dependent := relationTestIssue(t, map[string]any{
		"title": "前置依赖任务",
		"relations": []map[string]any{
			{"issue_id": blocker.ID, "relation_type": "dependency", "reason": "接口先于页面", "source": "suggestion"},
		},
	})
	var blockedCount int
	dbfx.QueryRow(t, "SELECT count(*) FROM issue_blocker WHERE issue_id=$1 AND blocker_issue_id=$2", dependent.ID, blocker.ID).Scan(&blockedCount)
	if blockedCount != 1 {
		t.Fatalf("dependency blocker edge not written: %d", blockedCount)
	}
	rels := listIssueRelations(t, dependent.ID)
	if len(rels) != 1 {
		t.Fatalf("expected 1 dependency relation, got %d", len(rels))
	}
	req := withURLParams(newRequest("DELETE", "/api/issues/"+dependent.ID+"/relations/"+rels[0].ID, nil), "id", dependent.ID, "relationId", rels[0].ID)
	testutil.Call(t, testHandler.DeleteIssueRelation, req).Want(http.StatusNoContent)
	dbfx.QueryRow(t, "SELECT count(*) FROM issue_blocker WHERE issue_id=$1 AND blocker_issue_id=$2", dependent.ID, blocker.ID).Scan(&blockedCount)
	if blockedCount != 0 {
		t.Fatalf("dependency blocker edge not cleared: %d", blockedCount)
	}
}

func TestIssueRelationCreateEndpoint(t *testing.T) {
	source := relationTestIssue(t, map[string]any{"title": "手动关联源"})
	target := relationTestIssue(t, map[string]any{"title": "手动关联目标"})
	body := map[string]any{"target_issue_id": target.ID, "relation_type": "related", "reason": "同一模块"}
	req := withURLParam(newRequest("POST", "/api/issues/"+source.ID+"/relations", body), "id", source.ID)
	testutil.Call(t, testHandler.CreateIssueRelation, req).Want(http.StatusCreated)
	// duplicate write conflicts.
	req = withURLParam(newRequest("POST", "/api/issues/"+source.ID+"/relations", body), "id", source.ID)
	testutil.Call(t, testHandler.CreateIssueRelation, req).Want(http.StatusConflict)
	// self relation rejected.
	req = withURLParam(newRequest("POST", "/api/issues/"+source.ID+"/relations", map[string]any{"target_issue_id": source.ID, "relation_type": "related"}), "id", source.ID)
	testutil.Call(t, testHandler.CreateIssueRelation, req).Want(http.StatusBadRequest)
	// weak rejected.
	req = withURLParam(newRequest("POST", "/api/issues/"+source.ID+"/relations", map[string]any{"target_issue_id": target.ID, "relation_type": "weak"}), "id", source.ID)
	testutil.Call(t, testHandler.CreateIssueRelation, req).Want(http.StatusBadRequest)
}

func suggestRelations(t *testing.T, body map[string]any) (int, []IssueRelationSuggestionItem, bool) {
	t.Helper()
	req := withURLParam(newRequest("POST", "/api/workspaces/"+testWorkspaceID+"/issue-relation-suggestions", body), "id", testWorkspaceID)
	resp := testutil.Call(t, testHandler.SuggestIssueRelations, req)
	var out struct {
		Items    []IssueRelationSuggestionItem `json:"items"`
		Degraded bool                          `json:"degraded"`
	}
	resp.JSON(&out)
	return resp.Code, out.Items, out.Degraded
}

func TestSuggestIssueRelationsKeywordFallbackAndRanking(t *testing.T) {
	projectA := dbfx.Project(t, "登录模块项目")
	projectB := dbfx.Project(t, "其他项目")
	sameProject := relationTestIssue(t, map[string]any{"title": "登录后页面空白 刷新才恢复", "project_id": projectA})
	otherProject := relationTestIssue(t, map[string]any{"title": "登录后页面空白 跳转失败", "project_id": projectB})
	unrelated := relationTestIssue(t, map[string]any{"title": "完全无关的账单导出", "project_id": projectA})
	_ = unrelated
	status, items, _ := suggestRelations(t, map[string]any{
		"title":      "登录后页面空白",
		"project_id": projectA,
	})
	if status != http.StatusOK {
		t.Fatalf("status = %d", status)
	}
	if len(items) == 0 || len(items) > 3 {
		t.Fatalf("expected 1..3 items, got %d", len(items))
	}
	if items[0].Issue.ID != sameProject.ID {
		t.Fatalf("same-project active candidate should rank first, got %s", items[0].Issue.ID)
	}
	foundOther := false
	for _, item := range items {
		if item.Issue.ID == otherProject.ID {
			foundOther = true
		}
		if item.Issue.ID == unrelated.ID {
			t.Fatalf("unrelated candidate returned")
		}
		if item.Reason == "" {
			t.Fatalf("reason empty")
		}
		if item.Issue.Identifier == "" || item.Issue.Project == nil {
			t.Fatalf("missing fields: %+v", item)
		}
	}
	if !foundOther {
		t.Fatalf("other-project keyword candidate missing")
	}
	// weak candidates never carry high_similarity.
	for _, item := range items {
		if item.RelationType != "duplicate" && item.HighSimilarity {
			t.Fatalf("high_similarity on non-duplicate: %+v", item)
		}
	}
}

func TestSuggestIssueRelationsEmptyAndShortInput(t *testing.T) {
	status, items, degraded := suggestRelations(t, map[string]any{"title": "x", "description": "short"})
	if status != http.StatusOK || len(items) != 0 || degraded {
		t.Fatalf("short input: status=%d items=%d degraded=%v", status, len(items), degraded)
	}
	status, items, _ = suggestRelations(t, map[string]any{"title": "zzzz-qqqq-不存在的主题-98765"})
	if status != http.StatusOK || len(items) != 0 {
		t.Fatalf("no match should be empty: status=%d items=%d", status, len(items))
	}
}

func TestSuggestIssueRelationsUsesLLM(t *testing.T) {
	target := relationTestIssue(t, map[string]any{"title": "登录跳转白屏问题"})
	project := dbfx.Project(t, "登录项目")
	dbfx.Exec(t, "UPDATE issue SET project_id=$2 WHERE id=$1", target.ID, project)
	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		body, _ := json.Marshal(map[string]any{
			"id": "chatcmpl-test",
			"choices": []map[string]any{{
				"index": 0,
				"message": map[string]any{
					"role":    "assistant",
					"content": `{"items":[{"issue_id":"` + target.ID + `","relation_type":"duplicate","reason":"标题语义一致，都提到登录跳转白屏；同属「登录项目」","high_similarity":true}]}`,
				},
				"finish_reason": "stop",
			}},
		})
		w.Write(body)
	}))
	defer srv.Close()
	previous := testHandler.LLM
	testHandler.LLM = llm.New(llm.Config{APIKey: "test", BaseURL: srv.URL, DefaultModel: "test-model"})
	t.Cleanup(func() { testHandler.LLM = previous })

	status, items, degraded := suggestRelations(t, map[string]any{"title": "登录后页面白屏", "project_id": project})
	if status != http.StatusOK || degraded {
		t.Fatalf("status=%d degraded=%v", status, degraded)
	}
	if calls != 1 {
		t.Fatalf("expected 1 LLM call, got %d", calls)
	}
	if len(items) != 1 || items[0].Issue.ID != target.ID || items[0].RelationType != "duplicate" || !items[0].HighSimilarity {
		t.Fatalf("unexpected LLM suggestion: %+v", items)
	}
	if strings.Contains(items[0].Reason, "%") {
		t.Fatalf("reason should explain the basis, not a percentage: %q", items[0].Reason)
	}
}

// seedSuggestionAttachment inserts an attachment row owned by the test member.
func seedSuggestionAttachment(t *testing.T, filename string) string {
	t.Helper()
	var id string
	if err := testPool.QueryRow(context.Background(), `
		INSERT INTO attachment (workspace_id, uploader_type, uploader_id, filename, url, content_type, size_bytes)
		VALUES ($1, 'member', $2, $3, $4, 'image/png', 1024)
		RETURNING id::text
	`, testWorkspaceID, testUserID, filename, "https://s3.example.com/test-bucket/"+filename).Scan(&id); err != nil {
		t.Fatalf("seed suggestion attachment: %v", err)
	}
	t.Cleanup(func() { testPool.Exec(context.Background(), `DELETE FROM attachment WHERE id = $1`, id) })
	return id
}

func TestSuggestIssueRelationsAttachmentTriggersLookup(t *testing.T) {
	target := relationTestIssue(t, map[string]any{"title": "登录后页面空白 刷新才恢复"})
	attID := seedSuggestionAttachment(t, "登录页面空白截图.png")
	// No title/description at all: the attachment alone must trigger the lookup.
	status, items, _ := suggestRelations(t, map[string]any{"attachment_ids": []string{attID}})
	if status != http.StatusOK {
		t.Fatalf("status = %d", status)
	}
	if len(items) == 0 || len(items) > 3 {
		t.Fatalf("attachment-only lookup should return 1..3 items, got %d", len(items))
	}
	found := false
	for _, item := range items {
		if item.Issue.ID == target.ID {
			found = true
		}
		if item.Reason == "" || strings.Contains(item.Reason, "%") {
			t.Fatalf("reason should explain the match basis, got %q", item.Reason)
		}
	}
	if !found {
		t.Fatalf("attachment filename keyword should recall %s, got %+v", target.ID, items)
	}
}

func TestSuggestIssueRelationsAttachmentBasisReachesLLM(t *testing.T) {
	target := relationTestIssue(t, map[string]any{"title": "登录后页面空白 刷新才恢复"})
	attID := seedSuggestionAttachment(t, "登录页面空白截图.png")
	var prompt string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		prompt += string(body)
		w.Header().Set("Content-Type", "application/json")
		out, _ := json.Marshal(map[string]any{
			"id": "chatcmpl-att",
			"choices": []map[string]any{{
				"index": 0,
				"message": map[string]any{
					"role":    "assistant",
					"content": `{"items":[{"issue_id":"` + target.ID + `","relation_type":"duplicate","reason":"附件「登录页面空白截图.png」与已有任务描述一致，同属登录模块","high_similarity":true}]}`,
				},
				"finish_reason": "stop",
			}},
		})
		_, _ = w.Write(out)
	}))
	defer srv.Close()
	previous := testHandler.LLM
	testHandler.LLM = llm.New(llm.Config{APIKey: "test", BaseURL: srv.URL, DefaultModel: "test-model"})
	t.Cleanup(func() { testHandler.LLM = previous })

	status, items, degraded := suggestRelations(t, map[string]any{"attachment_ids": []string{attID}})
	if status != http.StatusOK || degraded {
		t.Fatalf("status=%d degraded=%v", status, degraded)
	}
	if !strings.Contains(prompt, "登录页面空白截图.png") {
		t.Fatalf("attachment filename should be part of the LLM prompt: %s", prompt)
	}
	if len(items) != 1 || items[0].Issue.ID != target.ID {
		t.Fatalf("unexpected attachment suggestion: %+v", items)
	}
	if !strings.Contains(items[0].Reason, "附件") || strings.Contains(items[0].Reason, "%") {
		t.Fatalf("reason should cite the attachment, got %q", items[0].Reason)
	}
}
