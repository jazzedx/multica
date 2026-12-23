package workbench

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type projectFakeStore struct {
	*fakeStore
	folders []db.DocFolder
	docs    []db.Doc
}

func (s *projectFakeStore) LockDocTree(context.Context, pgtype.UUID) error { return nil }

func (s *projectFakeStore) ListDocFolders(context.Context, pgtype.UUID) ([]db.DocFolder, error) {
	return append([]db.DocFolder(nil), s.folders...), nil
}

func (s *projectFakeStore) CreateDocFolder(context.Context, db.CreateDocFolderParams) (db.DocFolder, error) {
	return db.DocFolder{}, fmt.Errorf("not supported in tests")
}

func (s *projectFakeStore) ListDocs(context.Context, pgtype.UUID) ([]db.ListDocsRow, error) {
	rows := make([]db.ListDocsRow, 0, len(s.docs))
	for _, doc := range s.docs {
		rows = append(rows, db.ListDocsRow{ID: doc.ID, WorkspaceID: doc.WorkspaceID, FolderID: doc.FolderID, Title: doc.Title, Revision: doc.Revision})
	}
	return rows, nil
}

func (s *projectFakeStore) GetDoc(_ context.Context, arg db.GetDocParams) (db.Doc, error) {
	for _, doc := range s.docs {
		if doc.ID == arg.ID && doc.WorkspaceID == arg.WorkspaceID {
			return doc, nil
		}
	}
	return db.Doc{}, fmt.Errorf("doc not found")
}

func (s *projectFakeStore) CreateDoc(context.Context, db.CreateDocParams) (db.Doc, error) {
	return db.Doc{}, fmt.Errorf("not supported in tests")
}

func (s *projectFakeStore) InsertDocVersion(context.Context, db.InsertDocVersionParams) (db.DocVersion, error) {
	return db.DocVersion{}, nil
}

func (s *projectFakeStore) InsertDocRevision(context.Context, db.InsertDocRevisionParams) error {
	return nil
}

func projectWorkbenchStore(t *testing.T) *projectFakeStore {
	t.Helper()
	workspace := mustUUID(t, testWorkspaceID)
	project := mustUUID(t, testProjectID)
	rootID := mustUUID(t, "aaaaaaaa-0000-0000-0000-000000000001")
	projectFolderID := mustUUID(t, "aaaaaaaa-0000-0000-0000-000000000002")
	materialsID := mustUUID(t, "aaaaaaaa-0000-0000-0000-000000000003")
	knowledgeID := mustUUID(t, "aaaaaaaa-0000-0000-0000-000000000004")
	stagesID := mustUUID(t, "aaaaaaaa-0000-0000-0000-000000000005")
	archiveID := mustUUID(t, "aaaaaaaa-0000-0000-0000-000000000006")
	memberRow := mustUUID(t, testMemberID)
	user := mustUUID(t, testUserID)

	projectTitle := "智能客服项目"
	projectFolder := db.DocFolder{ID: projectFolderID, WorkspaceID: workspace, ParentID: rootID, Title: fmt.Sprintf("%s (%s)", projectTitle, testProjectID)}
	parentNull := func() pgtype.UUID { return pgtype.UUID{} }
	root := db.DocFolder{ID: rootID, WorkspaceID: workspace, ParentID: parentNull(), Title: "项目知识库"}

	folders := []db.DocFolder{
		root,
		projectFolder,
		{ID: materialsID, WorkspaceID: workspace, ParentID: projectFolderID, Title: "01 原始素材"},
		{ID: knowledgeID, WorkspaceID: workspace, ParentID: projectFolderID, Title: "02 业务知识"},
		{ID: stagesID, WorkspaceID: workspace, ParentID: projectFolderID, Title: "03 阶段文档"},
		{ID: archiveID, WorkspaceID: workspace, ParentID: projectFolderID, Title: "04 复盘归档"},
	}

	docs := []db.Doc{
		{
			ID:           mustUUID(t, "bbbbbbbb-0000-0000-0000-000000000001"),
			WorkspaceID:  workspace,
			FolderID:     materialsID,
			Title:        "MAT-001 客户访谈纪要",
			Revision:     1,
			VersionCount: 1,
			Content:      "- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-01\n- 关联需求：无\n- 处理状态：已处理\n\n## 可检索文本\n\n客户希望微信渠道也能查询订单。\n",
		},
		{
			ID:           mustUUID(t, "bbbbbbbb-0000-0000-0000-000000000002"),
			WorkspaceID:  workspace,
			FolderID:     knowledgeID,
			Title:        "业务规则",
			Revision:     2,
			VersionCount: 1,
			Content:      "### BR-001 退款时限\n- 标题：退款时限\n- 内容：签收后 7 天内可退款。\n- 来源：MAT-001\n- 关联需求：无\n- 状态：已确认\n\n### OQ-001 发票规则\n- 标题：发票规则\n- 内容：是否支持电子发票待确认。\n- 来源：MAT-001\n- 关联需求：无\n- 状态：待确认\n",
		},
	}

	return &projectFakeStore{
		fakeStore: &fakeStore{
			member:  &db.Member{ID: memberRow, WorkspaceID: workspace, UserID: user, Role: "member"},
			project: &db.Project{ID: project, WorkspaceID: workspace, Title: projectTitle},
		},
		folders: folders,
		docs:    docs,
	}
}

func projectQuestion() map[string]string {
	return map[string]string{"projectId": testProjectID, "stageId": "research.knowledge", "message": "退款时限是多久？"}
}

func TestProjectReplyAnswersFromProjectKnowledgeBase(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"签收后 7 天内可退款（BR-001，已确认）。"}`}
	guardCalled := false

	var out availableReply
	callAssistant(t, Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(_ http.ResponseWriter, _ *http.Request, workspaceID string, _ pgtype.UUID) bool {
			guardCalled = true
			return workspaceID == testWorkspaceID
		},
	}, projectQuestion()).Want(http.StatusOK).JSON(&out)

	if !guardCalled {
		t.Fatal("project guard was not called")
	}
	if !out.Available || !strings.Contains(out.Reply, "BR-001") {
		t.Fatalf("response = %+v, want an available reply", out)
	}
	prompt := model.userPrompt
	for _, want := range []string{
		"智能客服项目",
		"research.knowledge",
		"项目知识库索引",
		"MAT-001",
		"客户访谈纪要",
		"BR-001",
		"退款时限",
		"签收后 7 天内可退款。",
		"已确认",
		"OQ-001",
		"发票规则",
		"待确认",
		"退款时限是多久？",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt does not carry %q:\n%s", want, prompt)
		}
	}
	for _, unwanted := range []string{
		"客户希望微信渠道也能查询订单。",
		"是否支持电子发票待确认。",
	} {
		if strings.Contains(prompt, unwanted) {
			t.Fatalf("prompt dumped unrelated content %q:\n%s", unwanted, prompt)
		}
	}
	if model.systemPrompt != projectSystemPrompt {
		t.Fatal("the model was not given the fixed project system prompt")
	}
	for _, want := range []string{"已确认", "待确认", "已废弃", "标明来源 ID"} {
		if !strings.Contains(model.systemPrompt, want) {
			t.Fatalf("project system prompt must mention %q", want)
		}
	}
}

func TestProjectReplyRetrievesBuriedMaterialInsteadOfTruncating(t *testing.T) {
	store := projectWorkbenchStore(t)
	materialsFolder := store.folders[2].ID
	store.docs = append(store.docs, db.Doc{
		ID:          mustUUID(t, "bbbbbbbb-0000-0000-0000-000000000003"),
		WorkspaceID: store.folders[0].WorkspaceID,
		FolderID:    materialsFolder,
		Title:       "MAT-002 长访谈记录",
		Revision:    1,
		Content: "- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-02\n- 关联需求：无\n- 处理状态：已处理\n\n## 可检索文本\n\n" +
			"开头填充标记。" + strings.Repeat("背景描述内容。", 1400) + "退款相关：签收后 7 天内可退款。\n",
	})
	model := &fakeModel{enabled: true, raw: `{"reply":"签收后 7 天内可退款（BR-001，已确认）。"}`}

	var out availableReply
	callAssistant(t, Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(_ http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
			return true
		},
	}, projectQuestion()).Want(http.StatusOK).JSON(&out)
	if !out.Available {
		t.Fatalf("response = %+v, want an available reply", out)
	}

	prompt := model.userPrompt
	if !strings.Contains(prompt, "签收后 7 天内可退款。") {
		t.Fatalf("prompt lost the buried fact:\n%s", prompt)
	}
	if strings.Contains(prompt, "开头填充标记。") {
		t.Fatalf("prompt dumped the start of the long material:\n%s", prompt)
	}
	if runes := utf8.RuneCountInString(prompt); runes > 5000 {
		t.Fatalf("prompt has %d runes, want a bounded retrieved context", runes)
	}
}

func TestProjectReplyScopesRetrievalToTheRequestedProject(t *testing.T) {
	store := projectWorkbenchStore(t)
	workspace := store.folders[0].WorkspaceID
	otherProjectID := "44444444-4444-4444-4444-444444444445"
	otherProjectFolderID := mustUUID(t, "aaaaaaaa-0000-0000-0000-000000000011")
	otherMaterialsID := mustUUID(t, "aaaaaaaa-0000-0000-0000-000000000012")
	store.folders = append(store.folders,
		db.DocFolder{ID: otherProjectFolderID, WorkspaceID: workspace, ParentID: store.folders[0].ID, Title: fmt.Sprintf("其他项目 (%s)", otherProjectID)},
		db.DocFolder{ID: otherMaterialsID, WorkspaceID: workspace, ParentID: otherProjectFolderID, Title: "01 原始素材"},
	)
	store.docs = append(store.docs, db.Doc{
		ID:          mustUUID(t, "bbbbbbbb-0000-0000-0000-000000000099"),
		WorkspaceID: workspace,
		FolderID:    otherMaterialsID,
		Title:       "MAT-099 其他项目访谈",
		Revision:    1,
		Content:     "- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-03\n- 关联需求：无\n- 处理状态：已处理\n\n## 可检索文本\n\n其他项目的退款时限为签收后 30 天。\n",
	})
	model := &fakeModel{enabled: true, raw: `{"reply":"签收后 7 天内可退款（BR-001，已确认）。"}`}

	callAssistant(t, Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(_ http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
			return true
		},
	}, projectQuestion()).Want(http.StatusOK)

	if strings.Contains(model.userPrompt, "MAT-099") || strings.Contains(model.userPrompt, "30 天") {
		t.Fatalf("prompt leaked another project's material:\n%s", model.userPrompt)
	}
}

func TestProjectReplyStopsWhenGuardDenies(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}

	callAssistant(t, Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(w http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
			w.WriteHeader(http.StatusNotFound)
			return false
		},
	}, projectQuestion()).Want(http.StatusNotFound)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none after a denied project", model.calls)
	}
}

func TestProjectReplyReportsMissingProjectAsNotFound(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.fakeStore.project = nil
	model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}

	callAssistant(t, Endpoint{Store: store, Runner: model}, projectQuestion()).Want(http.StatusNotFound)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none for a missing project", model.calls)
	}
}

func TestProjectReplyRejectsBadProjectID(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}
	callAssistant(t, Endpoint{Store: store, Runner: model}, map[string]string{
		"projectId": "not-a-uuid",
		"message":   "问题",
	}).Want(http.StatusBadRequest)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none for a rejected request", model.calls)
	}
}
