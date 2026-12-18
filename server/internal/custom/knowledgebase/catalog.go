package knowledgebase

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Folder keys used by the JSON response.
const (
	FolderKeyMaterials = "materials"
	FolderKeyKnowledge = "knowledge"
	FolderKeyStages    = "stages"
	FolderKeyArchive   = "archive"
)

// FolderRef identifies one convention folder. Exists is false when the folder
// has not been created yet; ID is then empty.
type FolderRef struct {
	ID       string `json:"id,omitempty"`
	Title    string `json:"title"`
	ParentID string `json:"parent_id,omitempty"`
	Exists   bool   `json:"exists"`
}

// TreeFolders groups the four required project subfolders.
type TreeFolders struct {
	Materials FolderRef `json:"materials"`
	Knowledge FolderRef `json:"knowledge"`
	Stages    FolderRef `json:"stages"`
	Archive   FolderRef `json:"archive"`
}

// DocSummary is the smallest doc reference returned in the catalog.
type DocSummary struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Revision int64  `json:"revision"`
	FolderID string `json:"folder_id,omitempty"`
}

// Tree is the located project knowledge-base folder structure.
type Tree struct {
	RootFolder    FolderRef   `json:"root_folder"`
	ProjectFolder FolderRef   `json:"project_folder"`
	Folders       TreeFolders `json:"folders"`
	IndexDoc      *DocSummary `json:"index_doc,omitempty"`
}

// CatalogIssue is one convention violation found while reading the tree. It is
// computed on read; nothing is stored.
type CatalogIssue struct {
	Scope    string `json:"scope"`
	DocID    string `json:"doc_id,omitempty"`
	DocTitle string `json:"doc_title,omitempty"`
	EntryID  string `json:"entry_id,omitempty"`
	Message  string `json:"message"`
}

// KnowledgeCatalogCategory is one of the six knowledge categories with its
// documents and aggregated entries.
type KnowledgeCatalogCategory struct {
	KnowledgeCategory
	Documents []DocSummary     `json:"documents"`
	Entries   []KnowledgeEntry `json:"entries"`
}

// Catalog is the full read-only view of one project's knowledge base, parsed
// from the existing docs on demand.
type Catalog struct {
	ProjectID        string                     `json:"project_id"`
	ProjectName      string                     `json:"project_name"`
	RootFolderTitle  string                     `json:"root_folder_title"`
	Exists           bool                       `json:"exists"`
	Tree             Tree                       `json:"tree"`
	Materials        []MaterialDoc              `json:"materials"`
	Knowledge        []KnowledgeCatalogCategory `json:"knowledge"`
	StageDocs        []StageDoc                 `json:"stage_docs"`
	ArchiveDocs      []DocSummary               `json:"archive_docs"`
	ValidationIssues []CatalogIssue             `json:"validation_issues"`
}

// Store is the slice of generated doc queries this package needs. Both
// *db.Queries and the in-memory test store satisfy it.
type Store interface {
	LockDocTree(ctx context.Context, workspaceID pgtype.UUID) error
	ListDocFolders(ctx context.Context, workspaceID pgtype.UUID) ([]db.DocFolder, error)
	CreateDocFolder(ctx context.Context, arg db.CreateDocFolderParams) (db.DocFolder, error)
	ListDocs(ctx context.Context, workspaceID pgtype.UUID) ([]db.ListDocsRow, error)
	GetDoc(ctx context.Context, arg db.GetDocParams) (db.Doc, error)
	CreateDoc(ctx context.Context, arg db.CreateDocParams) (db.Doc, error)
	InsertDocVersion(ctx context.Context, arg db.InsertDocVersionParams) (db.DocVersion, error)
	InsertDocRevision(ctx context.Context, arg db.InsertDocRevisionParams) error
}

var _ Store = (*db.Queries)(nil)

// EnsureInput identifies the project whose tree should exist and the actor
// attributed for created folders/docs.
type EnsureInput struct {
	WorkspaceID pgtype.UUID
	ProjectID   pgtype.UUID
	ProjectName string
	AuthorType  string
	AuthorID    pgtype.UUID
}

// EnsureResult reports what an ensure pass had to create plus the resulting
// catalog.
type EnsureResult struct {
	Catalog        *Catalog
	CreatedFolders int
	CreatedDocs    int
}

// LoadCatalog locates the project tree and parses every material, knowledge
// and stage doc in it. It never writes and needs no transaction.
func LoadCatalog(ctx context.Context, store Store, workspaceID pgtype.UUID, projectID, projectName string) (*Catalog, error) {
	folders, err := store.ListDocFolders(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("list doc folders: %w", err)
	}
	docs, err := store.ListDocs(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("list docs: %w", err)
	}

	projectID = strings.ToLower(strings.TrimSpace(projectID))
	catalog := &Catalog{
		ProjectID:        projectID,
		ProjectName:      projectName,
		RootFolderTitle:  RootFolderTitle,
		Tree:             locateTree(folders, docs, projectID, projectName),
		Materials:        []MaterialDoc{},
		Knowledge:        make([]KnowledgeCatalogCategory, len(KnowledgeCategories)),
		StageDocs:        []StageDoc{},
		ArchiveDocs:      []DocSummary{},
		ValidationIssues: []CatalogIssue{},
	}
	for i, category := range KnowledgeCategories {
		catalog.Knowledge[i] = KnowledgeCatalogCategory{
			KnowledgeCategory: category,
			Documents:         []DocSummary{},
			Entries:           []KnowledgeEntry{},
		}
	}
	projectFolder := catalog.Tree.ProjectFolder
	catalog.Exists = projectFolder.Exists
	if !projectFolder.Exists {
		return catalog, nil
	}

	docsByFolder := map[string][]db.ListDocsRow{}
	for _, doc := range docs {
		folderID := util.UUIDToString(doc.FolderID)
		docsByFolder[folderID] = append(docsByFolder[folderID], doc)
	}

	if indexDocs := findIndexDocs(docsByFolder[projectFolder.ID]); len(indexDocs) > 0 {
		summary := summaryFromRow(indexDocs[0])
		catalog.Tree.IndexDoc = &summary
	}

	seenMaterials := map[string]string{}
	for _, row := range docsByFolder[catalog.Tree.Folders.Materials.ID] {
		doc, err := store.GetDoc(ctx, db.GetDocParams{ID: row.ID, WorkspaceID: workspaceID})
		if err != nil {
			return nil, fmt.Errorf("load material doc %s: %w", util.UUIDToString(row.ID), err)
		}
		parsed := ParseMaterialDoc(doc.Title, doc.Content)
		parsed.DocID = util.UUIDToString(doc.ID)
		parsed.Revision = doc.Revision
		if parsed.MaterialID != "" {
			if firstDoc, duplicate := seenMaterials[parsed.MaterialID]; duplicate {
				parsed.Issues = append(parsed.Issues, "素材 ID 在多篇文档中重复："+parsed.MaterialID)
				catalog.ValidationIssues = append(catalog.ValidationIssues, CatalogIssue{
					Scope: "material", DocID: parsed.DocID, DocTitle: parsed.DocTitle,
					Message: "素材 ID " + parsed.MaterialID + " 与文档 " + firstDoc + " 重复",
				})
			} else {
				seenMaterials[parsed.MaterialID] = parsed.DocID
			}
		}
		appendItemIssues(catalog, "material", parsed.DocID, parsed.DocTitle, "", parsed.Issues)
		catalog.Materials = append(catalog.Materials, parsed)
	}

	seenKnowledge := map[string]string{}
	categoryIndex := map[string]int{}
	for i, category := range KnowledgeCategories {
		categoryIndex[category.Prefix] = i
	}
	for _, row := range docsByFolder[catalog.Tree.Folders.Knowledge.ID] {
		category, ok := KnowledgeCategoryForDocTitle(row.Title)
		if !ok {
			catalog.ValidationIssues = append(catalog.ValidationIssues, CatalogIssue{
				Scope: "knowledge", DocID: util.UUIDToString(row.ID), DocTitle: row.Title,
				Message: "文档标题不属于 6 类业务知识文档",
			})
			continue
		}
		doc, err := store.GetDoc(ctx, db.GetDocParams{ID: row.ID, WorkspaceID: workspaceID})
		if err != nil {
			return nil, fmt.Errorf("load knowledge doc %s: %w", util.UUIDToString(row.ID), err)
		}
		parsed := ParseKnowledgeDoc(category, doc.Title, doc.Content)
		parsed.DocID = util.UUIDToString(doc.ID)
		parsed.Revision = doc.Revision
		index := categoryIndex[category.Prefix]
		catalog.Knowledge[index].Documents = append(catalog.Knowledge[index].Documents, summaryFromDoc(doc))
		for i := range parsed.Entries {
			entry := parsed.Entries[i]
			if entry.ID != "" {
				if firstDoc, duplicate := seenKnowledge[entry.ID]; duplicate {
					entry.Issues = append(entry.Issues, "知识条目 ID 重复："+entry.ID+"（首见 "+firstDoc+"）")
				} else {
					seenKnowledge[entry.ID] = parsed.DocID
				}
			}
			for _, materialID := range entry.SourceMaterialIDs {
				if _, found := seenMaterials[materialID]; !found {
					entry.Issues = append(entry.Issues, "来源素材 ID 未找到："+materialID)
				}
			}
			appendItemIssues(catalog, "knowledge_entry", parsed.DocID, parsed.DocTitle, entry.ID, entry.Issues)
			catalog.Knowledge[index].Entries = append(catalog.Knowledge[index].Entries, entry)
		}
		appendItemIssues(catalog, "knowledge", parsed.DocID, parsed.DocTitle, "", parsed.Issues)
	}
	markMaterialExtraction(catalog)

	for _, row := range docsByFolder[catalog.Tree.Folders.Stages.ID] {
		doc, err := store.GetDoc(ctx, db.GetDocParams{ID: row.ID, WorkspaceID: workspaceID})
		if err != nil {
			return nil, fmt.Errorf("load stage doc %s: %w", util.UUIDToString(row.ID), err)
		}
		parsed := ParseStageDoc(doc.Title, doc.Content)
		parsed.DocID = util.UUIDToString(doc.ID)
		parsed.Revision = doc.Revision
		for _, entryID := range parsed.SourceKnowledgeIDs {
			if _, found := seenKnowledge[entryID]; !found {
				parsed.Issues = append(parsed.Issues, "来源知识条目未找到："+entryID)
			}
		}
		appendItemIssues(catalog, "stage_doc", parsed.DocID, parsed.DocTitle, "", parsed.Issues)
		catalog.StageDocs = append(catalog.StageDocs, parsed)
	}

	for _, row := range docsByFolder[catalog.Tree.Folders.Archive.ID] {
		catalog.ArchiveDocs = append(catalog.ArchiveDocs, summaryFromRow(row))
	}
	return catalog, nil
}

// Ensure creates the missing convention folders and the six base business
// knowledge docs idempotently, then returns the parsed catalog. The caller
// supplies a transactional Store. Nothing existing is renamed, moved or
// overwritten; a split knowledge doc such as `业务规则（1）` counts as the
// category's document.
func Ensure(ctx context.Context, store Store, input EnsureInput) (EnsureResult, error) {
	result := EnsureResult{}
	if err := store.LockDocTree(ctx, input.WorkspaceID); err != nil {
		return result, fmt.Errorf("lock doc tree: %w", err)
	}
	projectID := strings.ToLower(strings.TrimSpace(util.UUIDToString(input.ProjectID)))
	if projectID == "" {
		return result, fmt.Errorf("project id is required")
	}
	folders, err := store.ListDocFolders(ctx, input.WorkspaceID)
	if err != nil {
		return result, fmt.Errorf("list doc folders: %w", err)
	}
	docs, err := store.ListDocs(ctx, input.WorkspaceID)
	if err != nil {
		return result, fmt.Errorf("list docs: %w", err)
	}
	tree := locateTree(folders, docs, projectID, input.ProjectName)
	createFolder := func(title string, parentID pgtype.UUID, existing FolderRef) (FolderRef, error) {
		if existing.Exists {
			return existing, nil
		}
		created, err := store.CreateDocFolder(ctx, db.CreateDocFolderParams{
			WorkspaceID:   input.WorkspaceID,
			ParentID:      parentID,
			Title:         title,
			CreatedByType: input.AuthorType,
			CreatedByID:   input.AuthorID,
		})
		if err != nil {
			return FolderRef{}, fmt.Errorf("create folder %q: %w", title, err)
		}
		result.CreatedFolders++
		return FolderRef{
			ID:       util.UUIDToString(created.ID),
			Title:    created.Title,
			ParentID: util.UUIDToString(created.ParentID),
			Exists:   true,
		}, nil
	}

	var rootID pgtype.UUID
	root, err := createFolder(RootFolderTitle, pgtype.UUID{}, tree.RootFolder)
	if err != nil {
		return result, err
	}
	rootID = parseResultUUID(root.ID)
	tree.RootFolder = root

	canonicalProjectTitle := ProjectFolderTitle(input.ProjectName, projectID)
	if !tree.ProjectFolder.Exists {
		tree.ProjectFolder.Title = canonicalProjectTitle
	}
	projectFolder, err := createFolder(tree.ProjectFolder.Title, rootID, tree.ProjectFolder)
	if err != nil {
		return result, err
	}
	projectFolderID := parseResultUUID(projectFolder.ID)
	tree.ProjectFolder = projectFolder

	ensureSubfolder := func(target *FolderRef, title string) error {
		if target.Title == "" {
			target.Title = title
		}
		created, err := createFolder(title, projectFolderID, *target)
		if err != nil {
			return err
		}
		*target = created
		return nil
	}
	if err := ensureSubfolder(&tree.Folders.Materials, MaterialsFolderTitle); err != nil {
		return result, err
	}
	if err := ensureSubfolder(&tree.Folders.Knowledge, KnowledgeFolderTitle); err != nil {
		return result, err
	}
	if err := ensureSubfolder(&tree.Folders.Stages, StagesFolderTitle); err != nil {
		return result, err
	}
	if err := ensureSubfolder(&tree.Folders.Archive, ArchiveFolderTitle); err != nil {
		return result, err
	}

	presentCategories := map[string]bool{}
	for _, row := range docs {
		if util.UUIDToString(row.FolderID) != tree.Folders.Knowledge.ID {
			continue
		}
		if category, ok := KnowledgeCategoryForDocTitle(row.Title); ok {
			presentCategories[category.Prefix] = true
		}
	}
	for _, category := range KnowledgeCategories {
		if presentCategories[category.Prefix] {
			continue
		}
		title, content := KnowledgeDocSkeleton(category)
		created, err := createDocWithAudit(ctx, store, input.WorkspaceID, parseResultUUID(tree.Folders.Knowledge.ID),
			title, content, input.AuthorType, input.AuthorID)
		if err != nil {
			return result, fmt.Errorf("create knowledge doc %q: %w", title, err)
		}
		result.CreatedDocs++
		docs = append(docs, db.ListDocsRow{
			ID: created.ID, WorkspaceID: created.WorkspaceID, FolderID: created.FolderID,
			Title: created.Title, Revision: created.Revision, VersionCount: created.VersionCount,
		})
	}

	catalog, err := LoadCatalog(ctx, store, input.WorkspaceID, projectID, input.ProjectName)
	if err != nil {
		return result, err
	}
	result.Catalog = catalog
	return result, nil
}

func locateTree(folders []db.DocFolder, docs []db.ListDocsRow, projectID, projectName string) Tree {
	tree := Tree{
		RootFolder:    FolderRef{Title: RootFolderTitle},
		ProjectFolder: FolderRef{Title: ProjectFolderTitle(projectName, projectID)},
		Folders: TreeFolders{
			Materials: FolderRef{Title: MaterialsFolderTitle},
			Knowledge: FolderRef{Title: KnowledgeFolderTitle},
			Stages:    FolderRef{Title: StagesFolderTitle},
			Archive:   FolderRef{Title: ArchiveFolderTitle},
		},
	}

	var root *db.DocFolder
	for i := range folders {
		if !folders[i].ParentID.Valid && folders[i].Title == RootFolderTitle {
			root = &folders[i]
			break
		}
	}
	if root == nil {
		return tree
	}
	tree.RootFolder = FolderRef{ID: util.UUIDToString(root.ID), Title: root.Title, Exists: true}

	canonicalTitle := ProjectFolderTitle(projectName, projectID)
	var project *db.DocFolder
	for i := range folders {
		if !folders[i].ParentID.Valid || util.UUIDToString(folders[i].ParentID) != tree.RootFolder.ID {
			continue
		}
		if !ProjectFolderMatches(folders[i].Title, projectID) {
			continue
		}
		if folders[i].Title == canonicalTitle {
			project = &folders[i]
			break
		}
		if project == nil {
			project = &folders[i]
		}
	}
	if project == nil {
		return tree
	}
	tree.ProjectFolder = FolderRef{
		ID:       util.UUIDToString(project.ID),
		Title:    project.Title,
		ParentID: tree.RootFolder.ID,
		Exists:   true,
	}

	assign := func(target *FolderRef, title string) {
		for i := range folders {
			if util.UUIDToString(folders[i].ParentID) != tree.ProjectFolder.ID {
				continue
			}
			if folders[i].Title == title {
				*target = FolderRef{
					ID:       util.UUIDToString(folders[i].ID),
					Title:    folders[i].Title,
					ParentID: tree.ProjectFolder.ID,
					Exists:   true,
				}
				return
			}
		}
	}
	assign(&tree.Folders.Materials, MaterialsFolderTitle)
	assign(&tree.Folders.Knowledge, KnowledgeFolderTitle)
	assign(&tree.Folders.Stages, StagesFolderTitle)
	assign(&tree.Folders.Archive, ArchiveFolderTitle)
	return tree
}

func findIndexDocs(rows []db.ListDocsRow) []db.ListDocsRow {
	var found []db.ListDocsRow
	for _, row := range rows {
		if row.Title == IndexDocTitle {
			found = append(found, row)
		}
	}
	return found
}

func createDocWithAudit(ctx context.Context, store Store, workspaceID, folderID pgtype.UUID, title, content, authorType string, authorID pgtype.UUID) (db.Doc, error) {
	created, err := store.CreateDoc(ctx, db.CreateDocParams{
		WorkspaceID: workspaceID,
		FolderID:    folderID,
		Title:       title,
		Content:     content,
		AuthorType:  authorType,
		AuthorID:    authorID,
	})
	if err != nil {
		return db.Doc{}, err
	}
	authorIDString := util.UUIDToString(authorID)
	contributors, err := json.Marshal([]struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	}{{Type: authorType, ID: authorIDString}})
	if err != nil {
		contributors = []byte("[]")
	}
	if _, err := store.InsertDocVersion(ctx, db.InsertDocVersionParams{
		DocID:        created.ID,
		WorkspaceID:  workspaceID,
		Number:       1,
		Title:        created.Title,
		Content:      created.Content,
		AuthorType:   authorType,
		AuthorID:     authorID,
		Action:       "create",
		Contributors: contributors,
	}); err != nil {
		return db.Doc{}, fmt.Errorf("create doc version: %w", err)
	}
	if err := store.InsertDocRevision(ctx, db.InsertDocRevisionParams{
		DocID:    created.ID,
		Revision: created.Revision,
		Content:  created.Content,
	}); err != nil {
		return db.Doc{}, fmt.Errorf("create doc revision: %w", err)
	}
	return created, nil
}

// markMaterialExtraction derives each material's 未提取/已提取 badge in read
// mode: a non-deprecated knowledge entry citing the MAT id means drafts exist,
// and legacy 已处理 status is kept as extracted for older materials. Nothing
// is persisted or migrated.
func markMaterialExtraction(catalog *Catalog) {
	referenced := map[string]bool{}
	entryIDs := map[string][]string{}
	seen := map[string]map[string]bool{}
	for _, category := range catalog.Knowledge {
		for _, entry := range category.Entries {
			if strings.TrimSpace(entry.Status) == "已废弃" {
				continue
			}
			materialIDs := append([]string{}, entry.SourceMaterialIDs...)
			materialIDs = append(materialIDs, extractMaterialIDs(entry.Source)...)
			for _, materialID := range uniqueStrings(materialIDs) {
				referenced[materialID] = true
				if entry.ID == "" {
					continue
				}
				if seen[materialID] == nil {
					seen[materialID] = map[string]bool{}
				}
				if seen[materialID][entry.ID] {
					continue
				}
				seen[materialID][entry.ID] = true
				entryIDs[materialID] = append(entryIDs[materialID], entry.ID)
			}
		}
	}
	for i := range catalog.Materials {
		material := &catalog.Materials[i]
		if referenced[material.MaterialID] || strings.TrimSpace(material.Status) == "已处理" {
			material.Extracted = true
			material.ExtractedEntryIDs = entryIDs[material.MaterialID]
		}
	}
}

func appendItemIssues(catalog *Catalog, scope, docID, docTitle, entryID string, issues []string) {
	for _, message := range issues {
		catalog.ValidationIssues = append(catalog.ValidationIssues, CatalogIssue{
			Scope: scope, DocID: docID, DocTitle: docTitle, EntryID: entryID, Message: message,
		})
	}
}

func summaryFromRow(row db.ListDocsRow) DocSummary {
	return DocSummary{
		ID:       util.UUIDToString(row.ID),
		Title:    row.Title,
		Revision: row.Revision,
		FolderID: util.UUIDToString(row.FolderID),
	}
}

func summaryFromDoc(doc db.Doc) DocSummary {
	return DocSummary{
		ID:       util.UUIDToString(doc.ID),
		Title:    doc.Title,
		Revision: doc.Revision,
		FolderID: util.UUIDToString(doc.FolderID),
	}
}

func parseResultUUID(value string) pgtype.UUID {
	parsed, err := util.ParseUUID(value)
	if err != nil {
		return pgtype.UUID{}
	}
	return parsed
}
