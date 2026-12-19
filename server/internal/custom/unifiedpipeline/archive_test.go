package unifiedpipeline

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type fakeArchiveStore struct {
	workspace db.Workspace
	statuses  []db.IssueStatus
	children  map[string][]db.Issue
	comments  map[string][]db.Comment
	docsByID  map[string]db.Doc
	folders   []db.DocFolder
	docs      []db.ListDocsRow

	createdFolders   []db.CreateDocFolderParams
	createdDocs      []db.CreateDocParams
	createdVersions  []db.InsertDocVersionParams
	createdRevisions []db.InsertDocRevisionParams
	lockCalls        int
	nextID           int
}

func (f *fakeArchiveStore) nextUUID() pgtype.UUID {
	f.nextID++
	return util.MustParseUUID(fmt.Sprintf("00000000-0000-0000-0000-%012d", f.nextID))
}

func (f *fakeArchiveStore) GetWorkspace(context.Context, pgtype.UUID) (db.Workspace, error) {
	return f.workspace, nil
}

func (f *fakeArchiveStore) ListIssueStatusEntries(context.Context, db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error) {
	return f.statuses, nil
}

func (f *fakeArchiveStore) ListChildIssues(_ context.Context, parentID pgtype.UUID) ([]db.Issue, error) {
	return f.children[util.UUIDToString(parentID)], nil
}

func (f *fakeArchiveStore) ListCommentsForIssue(_ context.Context, arg db.ListCommentsForIssueParams) ([]db.Comment, error) {
	return f.comments[util.UUIDToString(arg.IssueID)], nil
}

func (f *fakeArchiveStore) GetDoc(_ context.Context, arg db.GetDocParams) (db.Doc, error) {
	return f.docsByID[util.UUIDToString(arg.ID)], nil
}

func (f *fakeArchiveStore) LockDocTree(context.Context, pgtype.UUID) error {
	f.lockCalls++
	return nil
}

func (f *fakeArchiveStore) ListDocFolders(context.Context, pgtype.UUID) ([]db.DocFolder, error) {
	return f.folders, nil
}

func (f *fakeArchiveStore) CreateDocFolder(_ context.Context, arg db.CreateDocFolderParams) (db.DocFolder, error) {
	f.createdFolders = append(f.createdFolders, arg)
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

func (f *fakeArchiveStore) ListDocs(context.Context, pgtype.UUID) ([]db.ListDocsRow, error) {
	return f.docs, nil
}

func (f *fakeArchiveStore) CreateDoc(_ context.Context, arg db.CreateDocParams) (db.Doc, error) {
	f.createdDocs = append(f.createdDocs, arg)
	doc := db.Doc{
		ID:            f.nextUUID(),
		WorkspaceID:   arg.WorkspaceID,
		FolderID:      arg.FolderID,
		Title:         arg.Title,
		Content:       arg.Content,
		Revision:      1,
		CreatedByType: arg.AuthorType,
		CreatedByID:   arg.AuthorID,
	}
	f.docs = append(f.docs, db.ListDocsRow{ID: doc.ID, WorkspaceID: doc.WorkspaceID, FolderID: doc.FolderID, Title: doc.Title})
	return doc, nil
}

func (f *fakeArchiveStore) InsertDocVersion(_ context.Context, arg db.InsertDocVersionParams) (db.DocVersion, error) {
	f.createdVersions = append(f.createdVersions, arg)
	return db.DocVersion{}, nil
}

func (f *fakeArchiveStore) InsertDocRevision(_ context.Context, arg db.InsertDocRevisionParams) error {
	f.createdRevisions = append(f.createdRevisions, arg)
	return nil
}

type fakeArchiveTransactor struct {
	store     *fakeArchiveStore
	commits   int
	rollbacks int
}

func (t *fakeArchiveTransactor) Begin(context.Context) (ArchiveStore, Tx, error) {
	return t.store, t, nil
}
func (t *fakeArchiveTransactor) Commit(context.Context) error   { t.commits++; return nil }
func (t *fakeArchiveTransactor) Rollback(context.Context) error { t.rollbacks++; return nil }

func archiveTestIssue(id, title, status string) db.Issue {
	return db.Issue{ID: util.MustParseUUID(id), Title: title, Status: status, Number: 100}
}

func archiveTestStore() *fakeArchiveStore {
	return &fakeArchiveStore{
		workspace: db.Workspace{ID: util.MustParseUUID("00000000-0000-0000-0000-000000000001")},
		statuses: []db.IssueStatus{
			{Key: "done", Category: "done"},
			{Key: "todo", Category: "started"},
		},
		children: map[string][]db.Issue{},
		comments: map[string][]db.Comment{},
		docsByID: map[string]db.Doc{},
	}
}

func archiveTestInput(issue db.Issue, prev string) ArchiveInput {
	return ArchiveInput{
		WorkspaceID:  issue.WorkspaceID,
		PrevStatus:   prev,
		Issue:        issue,
		WorkflowName: WorkflowName,
		IssuePrefix:  "MUL",
		AuthorType:   "member",
		AuthorID:     util.MustParseUUID("00000000-0000-0000-0000-000000000099"),
	}
}

func TestArchiveOnTerminalCreatesOneDocWithConfiguredFolder(t *testing.T) {
	store := archiveTestStore()
	store.workspace.Settings = []byte(`{"unified_archive_folder":{"parentTitle":"我的需求池","title":"沉淀区"}}`)
	root := archiveTestIssue("00000000-0000-0000-0000-000000000010", "导出报表", ArchivedStatusKey)
	root.WorkspaceID = store.workspace.ID
	store.comments[util.UUIDToString(root.ID)] = []db.Comment{{
		Content: "<!-- pipeline:gate gate=biz_audit -->\n<!-- pipeline:artifact stage=design_spec --> [调研报告](mention://doc/doc-1)",
		CreatedAt: pgtype.Timestamptz{
			Time:  time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
			Valid: true,
		},
	}}
	feature := archiveTestIssue("00000000-0000-0000-0000-000000000012", "报表配置", "backlog")
	feature.Number = 101
	feature.ParentIssueID = util.MustParseUUID("00000000-0000-0000-0000-000000000099")
	store.children[util.UUIDToString(root.ID)] = []db.Issue{feature}
	starter := &fakeArchiveTransactor{store: store}

	created, err := ArchiveOnTerminal(context.Background(), starter, archiveTestInput(root, ReadyToReleaseStatusKey))
	if err != nil || !created {
		t.Fatalf("first archive = %v, %v", created, err)
	}
	if len(store.createdDocs) != 1 {
		t.Fatalf("created %d docs, want 1", len(store.createdDocs))
	}
	doc := store.createdDocs[0]
	if doc.Title != "导出报表 知识沉淀归档" {
		t.Fatalf("doc title = %q", doc.Title)
	}
	if !strings.Contains(doc.Content, "| Design / Spec | [调研报告](mention://doc/doc-1) |") {
		t.Fatalf("artifact missing from content:\n%s", doc.Content)
	}
	if !strings.Contains(doc.Content, "| 业务审核 | 已签 |") || !strings.Contains(doc.Content, "| 统一上线 | 未签 |") {
		t.Fatalf("gate approvals missing from content:\n%s", doc.Content)
	}
	if !strings.Contains(doc.Content, "- 需求项：[MUL-100](mention://issue/MUL-100)") ||
		!strings.Contains(doc.Content, "  - MUL-101 未挂在根需求项下") {
		t.Fatalf("issue identifiers missing from content:\n%s", doc.Content)
	}
	if len(store.createdFolders) != 2 {
		t.Fatalf("created %d folders, want parent and child", len(store.createdFolders))
	}
	if store.createdFolders[0].Title != "我的需求池" || store.createdFolders[0].ParentID.Valid {
		t.Fatalf("parent folder = %+v", store.createdFolders[0])
	}
	if store.createdFolders[1].Title != "沉淀区" || store.createdFolders[1].ParentID != store.folders[0].ID {
		t.Fatalf("child folder = %+v", store.createdFolders[1])
	}
	if doc.FolderID != store.folders[1].ID {
		t.Fatalf("doc folder = %v, want %v", doc.FolderID, store.folders[1].ID)
	}
	if len(store.createdVersions) != 1 || len(store.createdRevisions) != 1 || starter.commits != 1 {
		t.Fatalf("versions=%d revisions=%d commits=%d", len(store.createdVersions), len(store.createdRevisions), starter.commits)
	}

	// Re-entering the terminal column with no status change must not write again.
	created, err = ArchiveOnTerminal(context.Background(), starter, archiveTestInput(root, ArchivedStatusKey))
	if err != nil || created || len(store.createdDocs) != 1 {
		t.Fatalf("re-entry archive = %v, %v, docs=%d", created, err, len(store.createdDocs))
	}
}

func TestArchiveOnTerminalOnlyFiresEnteringTerminalRoot(t *testing.T) {
	store := archiveTestStore()
	root := archiveTestIssue("00000000-0000-0000-0000-000000000010", "导出报表", ArchivedStatusKey)
	root.WorkspaceID = store.workspace.ID
	starter := &fakeArchiveTransactor{store: store}

	notYet := root
	notYet.Status = ReadyToReleaseStatusKey
	if created, err := ArchiveOnTerminal(context.Background(), starter, archiveTestInput(notYet, BizAuditStatusKey)); err != nil || created {
		t.Fatalf("ready-to-release archive = %v, %v", created, err)
	}
	child := root
	child.ParentIssueID = util.MustParseUUID("00000000-0000-0000-0000-000000000011")
	if created, err := ArchiveOnTerminal(context.Background(), starter, archiveTestInput(child, ReadyToReleaseStatusKey)); err != nil || created {
		t.Fatalf("child archive = %v, %v", created, err)
	}
	otherWorkflow := archiveTestInput(root, ReadyToReleaseStatusKey)
	otherWorkflow.WorkflowName = "其他流水线"
	if created, err := ArchiveOnTerminal(context.Background(), starter, otherWorkflow); err != nil || created {
		t.Fatalf("other workflow archive = %v, %v", created, err)
	}
	if len(store.createdDocs) != 0 {
		t.Fatalf("wrote %d docs for non-triggering writes", len(store.createdDocs))
	}
}

func TestArchiveOnTerminalSkipsAnExistingDoc(t *testing.T) {
	store := archiveTestStore()
	parentID := util.MustParseUUID("00000000-0000-0000-0000-000000000021")
	childID := util.MustParseUUID("00000000-0000-0000-0000-000000000022")
	store.folders = []db.DocFolder{
		{ID: parentID, WorkspaceID: store.workspace.ID, Title: "需求池"},
		{ID: childID, WorkspaceID: store.workspace.ID, ParentID: parentID, Title: "知识沉淀"},
	}
	store.docs = []db.ListDocsRow{{ID: util.MustParseUUID("00000000-0000-0000-0000-000000000023"), FolderID: childID, Title: "导出报表 知识沉淀归档"}}
	root := archiveTestIssue("00000000-0000-0000-0000-000000000010", "导出报表", ArchivedStatusKey)
	root.WorkspaceID = store.workspace.ID
	starter := &fakeArchiveTransactor{store: store}

	created, err := ArchiveOnTerminal(context.Background(), starter, archiveTestInput(root, ReadyToReleaseStatusKey))
	if err != nil || created {
		t.Fatalf("duplicate archive = %v, %v", created, err)
	}
	if len(store.createdDocs) != 0 || len(store.createdFolders) != 0 || len(store.createdVersions) != 0 {
		t.Fatalf("duplicate write: docs=%d folders=%d versions=%d", len(store.createdDocs), len(store.createdFolders), len(store.createdVersions))
	}
}

func TestArchiveOnTerminalBuildsDocWithMissingArtifactsAndGates(t *testing.T) {
	store := archiveTestStore()
	root := archiveTestIssue("00000000-0000-0000-0000-000000000010", "导出报表", ArchivedStatusKey)
	root.WorkspaceID = store.workspace.ID
	starter := &fakeArchiveTransactor{store: store}

	created, err := ArchiveOnTerminal(context.Background(), starter, archiveTestInput(root, ReadyToReleaseStatusKey))
	if err != nil || !created {
		t.Fatalf("archive = %v, %v", created, err)
	}
	content := store.createdDocs[0].Content
	if !strings.Contains(content, "暂无阶段产物。") {
		t.Fatalf("empty artifact section missing:\n%s", content)
	}
	if n := strings.Count(content, "未签"); n != 2 {
		t.Fatalf("unsigned gate count = %d, want 2", n)
	}
	parent := store.folders[0]
	child := store.folders[1]
	if parent.Title != "需求池" || child.Title != "知识沉淀" {
		t.Fatalf("default folders = %q / %q", parent.Title, child.Title)
	}
}

func TestResolveArchiveFolderDestination(t *testing.T) {
	tests := []struct {
		name     string
		settings []byte
		want     ArchiveFolderDestination
	}{
		{"default when unset", nil, ArchiveFolderDestination{ParentTitle: "需求池", Title: "知识沉淀"}},
		{"default when malformed", []byte("{not-json"), ArchiveFolderDestination{ParentTitle: "需求池", Title: "知识沉淀"}},
		{"configured", []byte(`{"unified_archive_folder":{"parentTitle":"我的需求池","title":"沉淀区"}}`), ArchiveFolderDestination{ParentTitle: "我的需求池", Title: "沉淀区"}},
		{"partial falls back", []byte(`{"unified_archive_folder":{"title":"沉淀区"}}`), ArchiveFolderDestination{ParentTitle: "需求池", Title: "沉淀区"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := ResolveArchiveFolderDestination(tt.settings); got != tt.want {
				t.Fatalf("folder = %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestArchiveOnTerminalWritesDualDocsWhenBothConfirmed(t *testing.T) {
	store := archiveTestStore()
	root := archiveTestIssue("00000000-0000-0000-0000-000000000010", "导出报表", ArchivedStatusKey)
	root.WorkspaceID = store.workspace.ID
	store.comments[util.UUIDToString(root.ID)] = []db.Comment{{
		Content: "<!-- pipeline:gate gate=biz_audit -->\n<!-- pipeline:gate gate=released -->",
		CreatedAt: pgtype.Timestamptz{
			Time:  time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
			Valid: true,
		},
	}}
	starter := &fakeArchiveTransactor{store: store}

	created, err := ArchiveOnTerminal(context.Background(), starter, archiveTestInput(root, ReadyToReleaseStatusKey))
	if err != nil || !created {
		t.Fatalf("dual archive = %v, %v", created, err)
	}
	if len(store.createdDocs) != 2 {
		t.Fatalf("created %d docs, want 2", len(store.createdDocs))
	}
	if store.createdDocs[0].Title != "导出报表 业务知识归档" ||
		store.createdDocs[1].Title != "导出报表 工程实践归档" {
		t.Fatalf("dual titles = %q / %q", store.createdDocs[0].Title, store.createdDocs[1].Title)
	}
	if len(store.createdVersions) != 2 || len(store.createdRevisions) != 2 || starter.commits != 1 {
		t.Fatalf("versions=%d revisions=%d commits=%d", len(store.createdVersions), len(store.createdRevisions), starter.commits)
	}

	created, err = ArchiveOnTerminal(context.Background(), starter, archiveTestInput(root, ArchivedStatusKey))
	if err != nil || created || len(store.createdDocs) != 2 {
		t.Fatalf("re-entry dual archive = %v, %v, docs=%d", created, err, len(store.createdDocs))
	}
}

func TestProjectArchiveDestination(t *testing.T) {
	dest := ProjectArchiveDestination("  项目一  ", "p1")
	if dest.ParentTitle != "项目一 (p1)" {
		t.Fatalf("parent title = %q", dest.ParentTitle)
	}
	if dest.Title != "04 复盘归档" {
		t.Fatalf("archive title = %q", dest.Title)
	}
	fallback := ProjectArchiveDestination("  ", "p2")
	if fallback.ParentTitle != "未命名项目 (p2)" {
		t.Fatalf("unnamed project parent = %q", fallback.ParentTitle)
	}
}

func TestArchiveOnTerminalTargetsProjectKnowledgeBase(t *testing.T) {
	store := archiveTestStore()
	starter := &fakeArchiveTransactor{store: store}
	root := archiveTestIssue("00000000-0000-0000-0000-000000000011", "导出报表", ArchivedStatusKey)
	root.ProjectID = util.MustParseUUID("00000000-0000-0000-0000-000000000055")

	input := archiveTestInput(root, ReadyToReleaseStatusKey)
	input.ProjectID = root.ProjectID
	input.ProjectTitle = "项目一"

	created, err := ArchiveOnTerminal(context.Background(), starter, input)
	if err != nil || !created {
		t.Fatalf("project archive = %v, %v", created, err)
	}
	// The three-level tree: 项目知识库 / 项目一 (id) / 04 复盘归档.
	if len(store.createdFolders) != 3 {
		t.Fatalf("created folders = %d, want 3", len(store.createdFolders))
	}
	if store.createdFolders[0].Title != "项目知识库" || store.createdFolders[0].ParentID.Valid {
		t.Fatalf("root folder = %q, parent valid=%v", store.createdFolders[0].Title, store.createdFolders[0].ParentID.Valid)
	}
	if store.createdFolders[1].Title != "项目一 (00000000-0000-0000-0000-000000000055)" {
		t.Fatalf("project folder = %q", store.createdFolders[1].Title)
	}
	if store.createdFolders[2].Title != "04 复盘归档" {
		t.Fatalf("archive folder = %q", store.createdFolders[2].Title)
	}
	if len(store.createdDocs) != 1 || store.createdDocs[0].FolderID != store.folders[2].ID {
		t.Fatalf("archive doc not filed into 04 复盘归档: %+v", store.createdDocs)
	}
}
