package knowledgebase

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type fakeStore struct {
	workspaceID pgtype.UUID
	folders     []db.DocFolder
	docs        []db.Doc
	versions    []db.InsertDocVersionParams
	revisions   []db.InsertDocRevisionParams
	locks       int
	nextID      int
}

func newFakeStore() *fakeStore {
	return &fakeStore{
		workspaceID: util.MustParseUUID("00000000-0000-0000-0000-000000000001"),
		nextID:      1000,
	}
}

func (f *fakeStore) nextUUID() pgtype.UUID {
	f.nextID++
	return util.MustParseUUID(fmt.Sprintf("00000000-0000-0000-0000-%012d", f.nextID))
}

func (f *fakeStore) LockDocTree(context.Context, pgtype.UUID) error {
	f.locks++
	return nil
}

func (f *fakeStore) ListDocFolders(context.Context, pgtype.UUID) ([]db.DocFolder, error) {
	return append([]db.DocFolder(nil), f.folders...), nil
}

func (f *fakeStore) CreateDocFolder(_ context.Context, arg db.CreateDocFolderParams) (db.DocFolder, error) {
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

func (f *fakeStore) ListDocs(context.Context, pgtype.UUID) ([]db.ListDocsRow, error) {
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

func (f *fakeStore) GetDoc(_ context.Context, arg db.GetDocParams) (db.Doc, error) {
	for _, doc := range f.docs {
		if doc.ID == arg.ID && doc.WorkspaceID == arg.WorkspaceID {
			return doc, nil
		}
	}
	return db.Doc{}, fmt.Errorf("doc not found")
}

func (f *fakeStore) GetDocForUpdate(ctx context.Context, arg db.GetDocForUpdateParams) (db.Doc, error) {
	return f.GetDoc(ctx, db.GetDocParams{ID: arg.ID, WorkspaceID: arg.WorkspaceID})
}

func (f *fakeStore) UpdateDocContent(_ context.Context, arg db.UpdateDocContentParams) (db.Doc, error) {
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

func (f *fakeStore) CreateDoc(_ context.Context, arg db.CreateDocParams) (db.Doc, error) {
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

func (f *fakeStore) InsertDocVersion(_ context.Context, arg db.InsertDocVersionParams) (db.DocVersion, error) {
	f.versions = append(f.versions, arg)
	return db.DocVersion{}, nil
}

func (f *fakeStore) GetDocVersion(_ context.Context, arg db.GetDocVersionParams) (db.DocVersion, error) {
	for _, version := range f.versions {
		if version.DocID == arg.DocID && version.Number == arg.Number {
			return db.DocVersion{
				DocID:       version.DocID,
				WorkspaceID: version.WorkspaceID,
				Number:      version.Number,
				Title:       version.Title,
				Content:     version.Content,
			}, nil
		}
	}
	return db.DocVersion{}, fmt.Errorf("doc version not found")
}

func (f *fakeStore) InsertDocRevision(_ context.Context, arg db.InsertDocRevisionParams) error {
	f.revisions = append(f.revisions, arg)
	return nil
}

func (f *fakeStore) addDoc(folderID pgtype.UUID, title, content string) db.Doc {
	f.nextID++
	doc := db.Doc{
		ID:           util.MustParseUUID(fmt.Sprintf("00000000-0000-0000-0000-%012d", f.nextID)),
		WorkspaceID:  f.workspaceID,
		FolderID:     folderID,
		Title:        title,
		Content:      content,
		Revision:     1,
		VersionCount: 1,
	}
	f.docs = append(f.docs, doc)
	return doc
}

func (f *fakeStore) addFolder(title string, parent pgtype.UUID) db.DocFolder {
	folder := db.DocFolder{
		ID:          f.nextUUID(),
		WorkspaceID: f.workspaceID,
		ParentID:    parent,
		Title:       title,
	}
	f.folders = append(f.folders, folder)
	return folder
}

func testEnsureInput() EnsureInput {
	return EnsureInput{
		WorkspaceID: util.MustParseUUID("00000000-0000-0000-0000-000000000001"),
		ProjectID:   util.MustParseUUID(sampleProjectID),
		ProjectName: "支付中台",
		AuthorType:  "member",
		AuthorID:    util.MustParseUUID("00000000-0000-0000-0000-000000000099"),
	}
}

func TestEnsureCreatesTreeAndKnowledgeDocsWithoutTouchingLegacy(t *testing.T) {
	store := newFakeStore()
	legacyRoot := store.addFolder("需求池", pgtype.UUID{})
	legacyResearch := store.addFolder("调研", legacyRoot.ID)
	legacyDoc := store.addDoc(legacyResearch.ID, "旧调研记录", "旧内容不改写")

	result, err := Ensure(context.Background(), store, testEnsureInput())
	if err != nil {
		t.Fatalf("ensure: %v", err)
	}
	if result.CreatedFolders != 6 || result.CreatedDocs != 6 {
		t.Fatalf("unexpected creation counts: folders=%d docs=%d", result.CreatedFolders, result.CreatedDocs)
	}
	catalog := result.Catalog
	if catalog == nil || !catalog.Exists {
		t.Fatal("ensure must return an existing catalog")
	}
	if catalog.Tree.RootFolder.Title != RootFolderTitle || catalog.Tree.ProjectFolder.Title != "支付中台 ("+sampleProjectID+")" {
		t.Fatalf("unexpected tree titles: %+v", catalog.Tree)
	}
	for name, folder := range map[string]FolderRef{
		"materials": catalog.Tree.Folders.Materials,
		"knowledge": catalog.Tree.Folders.Knowledge,
		"stages":    catalog.Tree.Folders.Stages,
		"archive":   catalog.Tree.Folders.Archive,
	} {
		if !folder.Exists || folder.ID == "" {
			t.Fatalf("folder %s not created: %+v", name, folder)
		}
	}
	if len(catalog.Knowledge) != len(KnowledgeCategories) {
		t.Fatalf("expected %d categories, got %d", len(KnowledgeCategories), len(catalog.Knowledge))
	}
	for _, category := range catalog.Knowledge {
		if len(category.Documents) != 1 || category.Documents[0].Title != category.Title {
			t.Fatalf("category %s missing base doc: %+v", category.Title, category.Documents)
		}
	}
	if len(store.versions) != 6 || len(store.revisions) != 6 {
		t.Fatalf("each created doc needs version+revision: versions=%d revisions=%d", len(store.versions), len(store.revisions))
	}
	if store.locks != 1 {
		t.Fatalf("ensure must lock the doc tree once, got %d", store.locks)
	}

	// Legacy folder/doc stay untouched.
	if len(store.folders) == 0 || store.folders[0].Title != "需求池" || store.docs[0].Title != "旧调研记录" || store.docs[0].Content != "旧内容不改写" {
		t.Fatalf("legacy folder or doc was modified: %+v / %+v", store.folders[0], store.docs[0])
	}
	_ = legacyDoc

	// A member edit to a knowledge doc must survive a re-run.
	knowledgeFolderID := parseResultUUID(catalog.Tree.Folders.Knowledge.ID)
	for i := range store.docs {
		if store.docs[i].FolderID == knowledgeFolderID && store.docs[i].Title == "业务流程" {
			store.docs[i].Content = "# 业务流程\n\n已有人工编辑"
			store.docs[i].Revision = 3
		}
	}
	again, err := Ensure(context.Background(), store, testEnsureInput())
	if err != nil {
		t.Fatalf("second ensure: %v", err)
	}
	if again.CreatedFolders != 0 || again.CreatedDocs != 0 {
		t.Fatalf("second ensure must be a no-op: folders=%d docs=%d", again.CreatedFolders, again.CreatedDocs)
	}
	foundEdited := false
	for _, category := range again.Catalog.Knowledge {
		if category.Title == "业务流程" && len(category.Documents) == 1 && category.Documents[0].Revision == 3 {
			foundEdited = true
		}
	}
	if !foundEdited {
		t.Fatal("ensure overwrote an existing knowledge doc")
	}
}

func TestLoadCatalogParsesConventionsAndBuildsTrace(t *testing.T) {
	store := newFakeStore()
	ensured, err := Ensure(context.Background(), store, testEnsureInput())
	if err != nil {
		t.Fatalf("ensure: %v", err)
	}
	tree := ensured.Catalog.Tree

	materialTitle, materialContent, err := BuildMaterialDoc(MaterialInput{
		MaterialID:          "MAT-001",
		Title:               "客户访谈记录",
		MaterialType:        "访谈记录",
		Source:              "客户张三",
		CollectedAt:         "2026-12-17",
		RelatedRequirements: []string{"MULT-91"},
		SearchableText:      "按项目沉淀素材与业务知识。",
	})
	if err != nil {
		t.Fatalf("build material: %v", err)
	}
	materialDoc := store.addDoc(parseResultUUID(tree.Folders.Materials.ID), materialTitle, materialContent)

	knowledgeFolderID := parseResultUUID(tree.Folders.Knowledge.ID)
	var ruleDocID, oqDocID string
	for i := range store.docs {
		if store.docs[i].FolderID != knowledgeFolderID {
			continue
		}
		switch store.docs[i].Title {
		case "业务规则":
			entry, err := RenderKnowledgeEntry(KnowledgeEntryInput{
				ID:                  "BR-001",
				Title:               "退款需审批",
				Content:             "退款金额大于 1000 需主管审批。",
				Source:              "[MAT-001 客户访谈记录](mention://doc/" + util.UUIDToString(materialDoc.ID) + ")",
				RelatedRequirements: []string{"MULT-91"},
				Status:              EntryStatusConfirmed,
			})
			if err != nil {
				t.Fatalf("render rule entry: %v", err)
			}
			store.docs[i].Content = "# 业务规则\n\n" + entry
			ruleDocID = util.UUIDToString(store.docs[i].ID)
		case "待确认问题":
			entry, err := RenderKnowledgeEntry(KnowledgeEntryInput{
				ID:                  "OQ-001",
				Title:               "退款审批阈值是否分客户等级",
				Content:             "待业务确认。",
				Source:              "[BR-001](mention://doc/" + ruleDocID + ")",
				RelatedRequirements: []string{"MULT-91"},
				Status:              EntryStatusPending,
			})
			if err != nil {
				t.Fatalf("render oq entry: %v", err)
			}
			store.docs[i].Content = "# 待确认问题\n\n" + entry
			oqDocID = util.UUIDToString(store.docs[i].ID)
		}
	}
	_ = oqDocID

	stageTitle, stageContent, err := BuildStageDoc(StageInput{
		Title:               "PRD - MULT-91 项目知识库目录与文档约定",
		Project:             "支付中台",
		RelatedRequirements: []string{"MULT-91"},
		Category:            StageCategoryPRD,
		VersionNote:         "v1 草稿",
		SourceKnowledgeIDs:  []string{"BR-001"},
		Body:                "## 背景\n知识库约定。",
	})
	if err != nil {
		t.Fatalf("build stage: %v", err)
	}
	store.addDoc(parseResultUUID(tree.Folders.Stages.ID), stageTitle, stageContent)
	store.addDoc(parseResultUUID(tree.Folders.Archive.ID), "业务知识归档 - MULT-91", "归档正文")
	store.addDoc(parseResultUUID(tree.ProjectFolder.ID), IndexDocTitle, "# 项目知识索引\n")

	// Renamed project still locates the same project folder by embedded id.
	catalog, err := LoadCatalog(context.Background(), store, store.workspaceID, sampleProjectID, "支付中台（新名）")
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	if !catalog.Exists || catalog.Tree.ProjectFolder.Title != "支付中台 ("+sampleProjectID+")" {
		t.Fatalf("renamed project did not locate the folder: %+v", catalog.Tree.ProjectFolder)
	}
	if catalog.Tree.IndexDoc == nil || catalog.Tree.IndexDoc.Title != IndexDocTitle {
		t.Fatalf("index doc not located: %+v", catalog.Tree.IndexDoc)
	}
	if len(catalog.ValidationIssues) != 0 {
		t.Fatalf("clean docs must produce no validation issues: %+v", catalog.ValidationIssues)
	}
	if len(catalog.Materials) != 1 || catalog.Materials[0].MaterialID != "MAT-001" {
		t.Fatalf("material not parsed: %+v", catalog.Materials)
	}
	if len(catalog.StageDocs) != 1 || catalog.StageDocs[0].Category != StageCategoryPRD {
		t.Fatalf("stage doc not parsed: %+v", catalog.StageDocs)
	}
	if len(catalog.ArchiveDocs) != 1 || catalog.ArchiveDocs[0].Title != "业务知识归档 - MULT-91" {
		t.Fatalf("archive docs not listed: %+v", catalog.ArchiveDocs)
	}

	graph := BuildTrace(catalog)
	var requirement *TraceRequirement
	for i := range graph.Requirements {
		if graph.Requirements[i].RequirementID == "MULT-91" {
			requirement = &graph.Requirements[i]
		}
	}
	if requirement == nil {
		t.Fatalf("requirement node missing: %+v", graph.Requirements)
	}
	if !containsString(requirement.MaterialIDs, "MAT-001") || !containsString(requirement.KnowledgeIDs, "BR-001") || !containsString(requirement.KnowledgeIDs, "OQ-001") {
		t.Fatalf("requirement forward trace incomplete: %+v", requirement)
	}
	if !containsString(requirement.StageDocTitles, "PRD - MULT-91 项目知识库目录与文档约定") {
		t.Fatalf("requirement stage doc trace missing: %+v", requirement)
	}
	var material *TraceMaterial
	for i := range graph.Materials {
		if graph.Materials[i].MaterialID == "MAT-001" {
			material = &graph.Materials[i]
		}
	}
	if material == nil || !containsString(material.ReferencedByKnowledgeIDs, "BR-001") {
		t.Fatalf("reverse material trace missing: %+v", material)
	}
	var rule *TraceKnowledge
	for i := range graph.Knowledge {
		if graph.Knowledge[i].EntryID == "BR-001" {
			rule = &graph.Knowledge[i]
		}
	}
	if rule == nil || !containsString(rule.SourceMaterialIDs, "MAT-001") || !containsString(rule.RelatedRequirements, "MULT-91") ||
		!containsString(rule.ReferencedByStageDocTitles, "PRD - MULT-91 项目知识库目录与文档约定") {
		t.Fatalf("knowledge trace incomplete: %+v", rule)
	}
}

func TestLoadCatalogReportsConventionViolations(t *testing.T) {
	store := newFakeStore()
	ensured, err := Ensure(context.Background(), store, testEnsureInput())
	if err != nil {
		t.Fatalf("ensure: %v", err)
	}
	tree := ensured.Catalog.Tree
	store.addDoc(parseResultUUID(tree.Folders.Materials.ID), "随口记录", "- 素材类型：访谈\n")
	store.addDoc(parseResultUUID(tree.Folders.Knowledge.ID), "随手记", "# 随手记\n")
	ruleDoc := store.addDoc(parseResultUUID(tree.Folders.Knowledge.ID), "业务规则（2）", "# 业务规则\n\n### OQ-009 放错位置\n- 标题：放错位置\n- 内容：x\n- 来源：y\n- 关联需求：MULT-1\n- 状态：待确认\n")
	_ = ruleDoc
	store.addDoc(parseResultUUID(tree.Folders.Stages.ID), "PRD - 不完整", "- 项目：p\n")
	store.addDoc(parseResultUUID(tree.Folders.Stages.ID), "PRD - 悬空引用",
		"- 项目：p\n- 关联需求：MULT-1\n- 文档类型：PRD\n- 状态/版本说明：v1\n- 来源知识条目：BR-999\n")
	for i := range store.docs {
		if store.docs[i].FolderID == parseResultUUID(tree.Folders.Knowledge.ID) && store.docs[i].Title == "待确认问题" {
			store.docs[i].Content = "# 待确认问题\n\n### OQ-002 悬空素材\n- 标题：悬空素材\n- 内容：x\n- 来源：MAT-404\n- 关联需求：MULT-1\n- 状态：待确认\n"
		}
	}

	catalog, err := LoadCatalog(context.Background(), store, store.workspaceID, sampleProjectID, "支付中台")
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	if len(catalog.ValidationIssues) == 0 {
		t.Fatal("violations must surface in validation_issues")
	}
	joined := ""
	for _, issue := range catalog.ValidationIssues {
		joined += issue.Scope + ":" + issue.Message + "|"
	}
	for _, want := range []string{"material:", "knowledge:文档标题不属于", "knowledge_entry:条目 ID 前缀不属于当前类型", "knowledge_entry:来源素材 ID 未找到：MAT-404", "stage_doc:缺少字段：文档类型", "stage_doc:来源知识条目未找到：BR-999"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing validation issue %q in %s", want, joined)
		}
	}
}

func TestLoadCatalogMarksMaterialExtractionState(t *testing.T) {
	store := newFakeStore()
	ensured, err := Ensure(context.Background(), store, testEnsureInput())
	if err != nil {
		t.Fatalf("ensure: %v", err)
	}
	tree := ensured.Catalog.Tree

	addMaterial := func(id, status string) {
		title, content, err := BuildMaterialDoc(MaterialInput{
			MaterialID:     id,
			Title:          "素材 " + id,
			MaterialType:   "访谈纪要",
			Source:         "客户现场",
			CollectedAt:    "2026-12-18",
			Status:         status,
			SearchableText: "素材正文 " + id,
		})
		if err != nil {
			t.Fatalf("build material %s: %v", id, err)
		}
		store.addDoc(parseResultUUID(tree.Folders.Materials.ID), title, content)
	}
	addMaterial("MAT-001", MaterialStatusPending)
	addMaterial("MAT-002", MaterialStatusPending)
	addMaterial("MAT-003", MaterialStatusPending)
	addMaterial("MAT-004", MaterialStatusProcessed)

	renderEntry := func(id, source, status string) string {
		rendered, err := RenderKnowledgeEntry(KnowledgeEntryInput{
			ID:                  id,
			Title:               "规则 " + id,
			Content:             "规则内容 " + id,
			Source:              source,
			RelatedRequirements: []string{},
			Status:              status,
		})
		if err != nil {
			t.Fatalf("render entry %s: %v", id, err)
		}
		return rendered
	}
	knowledgeFolderID := parseResultUUID(tree.Folders.Knowledge.ID)
	for i := range store.docs {
		if store.docs[i].FolderID != knowledgeFolderID || store.docs[i].Title != "业务规则" {
			continue
		}
		store.docs[i].Content = "# 业务规则\n\n" +
			renderEntry("BR-001", "MAT-001", EntryStatusPending) + "\n" +
			renderEntry("BR-002", "MAT-002", EntryStatusDeprecated) + "\n" +
			renderEntry("BR-003", "MAT-003", EntryStatusConfirmed) + "\n"
	}

	catalog, err := LoadCatalog(context.Background(), store, store.workspaceID, sampleProjectID, "支付中台")
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	byID := map[string]MaterialDoc{}
	for _, material := range catalog.Materials {
		byID[material.MaterialID] = material
	}
	assertExtracted := func(id string, want bool, wantEntries ...string) {
		t.Helper()
		material, ok := byID[id]
		if !ok {
			t.Fatalf("material %s missing", id)
		}
		if material.Extracted != want {
			t.Fatalf("material %s extracted=%v, want %v", id, material.Extracted, want)
		}
		if len(material.ExtractedEntryIDs) != len(wantEntries) {
			t.Fatalf("material %s extracted entries=%v, want %v", id, material.ExtractedEntryIDs, wantEntries)
		}
		for i, wantEntry := range wantEntries {
			if material.ExtractedEntryIDs[i] != wantEntry {
				t.Fatalf("material %s extracted entries=%v, want %v", id, material.ExtractedEntryIDs, wantEntries)
			}
		}
	}
	assertExtracted("MAT-001", true, "BR-001")
	assertExtracted("MAT-002", false)
	assertExtracted("MAT-003", true, "BR-003")
	assertExtracted("MAT-004", true)
}

func TestLoadCatalogOnMissingTreeDoesNotCreate(t *testing.T) {
	store := newFakeStore()
	before := len(store.folders)
	catalog, err := LoadCatalog(context.Background(), store, store.workspaceID, sampleProjectID, "支付中台")
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	if catalog.Exists || len(store.folders) != before || len(store.docs) != 0 {
		t.Fatalf("read must not create anything: exists=%v folders=%d docs=%d", catalog.Exists, len(store.folders), len(store.docs))
	}
	if catalog.Tree.Folders.Materials.Title != MaterialsFolderTitle || catalog.Tree.Folders.Archive.Exists {
		t.Fatalf("missing tree should expose canonical titles and exists=false: %+v", catalog.Tree)
	}
}
