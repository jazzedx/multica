package workbench

import (
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func dbComment(store *fakeStore, content string) db.Comment {
	return db.Comment{
		IssueID:     store.issue.ID,
		WorkspaceID: store.issue.WorkspaceID,
		AuthorType:  "member",
		AuthorID:    store.member.UserID,
		Content:     content,
	}
}

func analysisQuestion() map[string]string {
	return map[string]string{
		"issueId":   testIssueID,
		"projectId": testProjectID,
		"stageId":   analysisStageID,
		"message":   "请给出范围与 OQ 处理建议",
	}
}

func TestAnalysisReplyCarriesTheAnalysisPackageAndDraftFields(t *testing.T) {
	store := workbenchStore(t)
	store.issue.Description = pgtype.Text{
		String: `支持列表导出。

## 来源追溯

- 来源：客户
- 素材：MAT-001
- 知识条目：BR-001、OQ-001
- 阶段文档：[导出 PRD](mention://doc/doc-prd)
`,
		Valid: true,
	}
	store.comments = append(store.comments,
		// A workbench-chat comment must stay out of the flow facts but appear
		// in the analysis conversation.
		dbComment(store, "/note <!-- analysis:session requirement=REQ-0241 role=user -->\n范围是否包含导出？"),
		dbComment(store, "普通需求评论。"),
	)
	model := &fakeModel{
		enabled: true,
		raw:     `{"reply":"建议先确认 OQ-001。","scopeDraft":["列表导出"],"exclusionDraft":["导入"],"oqSuggestions":[{"id":"OQ-001","decision":"延后","owner":"张三"}]}`,
	}

	var out availableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, analysisQuestion()).
		Want(http.StatusOK).
		JSON(&out)

	if !out.Available || out.Reply != "建议先确认 OQ-001。" {
		t.Fatalf("response = %+v, want available reply", out)
	}
	if len(out.ScopeDraft) != 1 || out.ScopeDraft[0] != "列表导出" {
		t.Fatalf("scopeDraft = %v", out.ScopeDraft)
	}
	if len(out.ExclusionDraft) != 1 || out.ExclusionDraft[0] != "导入" {
		t.Fatalf("exclusionDraft = %v", out.ExclusionDraft)
	}
	if len(out.OQSuggestions) != 1 || out.OQSuggestions[0].ID != "OQ-001" || out.OQSuggestions[0].Owner != "张三" {
		t.Fatalf("oqSuggestions = %+v", out.OQSuggestions)
	}
	if model.systemPrompt != analysisSystemPrompt {
		t.Fatal("analysis request did not use the fixed analysis system prompt")
	}
	prompt := model.userPrompt
	for _, want := range []string{
		"【来源追溯】",
		"MAT-001",
		"BR-001",
		"OQ-001",
		"doc-prd",
		"【缺口清单】",
		"范围是否包含导出？",
		"【本次提问】",
		"请给出范围与 OQ 处理建议",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("analysis prompt does not carry %q:\n%s", want, prompt)
		}
	}
}

func TestAnalysisReplyHonorsProjectGuardAndProjectMismatch(t *testing.T) {
	store := workbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}
	guardCalled := false
	callAssistant(t, Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(w http.ResponseWriter, r *http.Request, workspaceID string, projectID pgtype.UUID) bool {
			guardCalled = true
			w.WriteHeader(http.StatusNotFound)
			return false
		},
	}, analysisQuestion()).Want(http.StatusNotFound)
	if !guardCalled {
		t.Fatal("project guard was not called for the issue's project")
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none when the project is not visible", model.calls)
	}

	model = &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}
	otherProject := map[string]string{
		"issueId":   testIssueID,
		"projectId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
		"stageId":   analysisStageID,
		"message":   "问题",
	}
	callAssistant(t, Endpoint{Store: workbenchStore(t), Runner: model}, otherProject).
		Want(http.StatusNotFound)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none when projectId does not match the issue project", model.calls)
	}
}
