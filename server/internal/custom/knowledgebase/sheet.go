package knowledgebase

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type confirmationDomain struct {
	Code         string
	Title        string
	CategoryKeys []string
}

// confirmationDomains mirrors the research workbench's four view-only domains.
var confirmationDomains = []confirmationDomain{
	{Code: "MOD", Title: "业务功能模块", CategoryKeys: []string{"business_term", "role_responsibility"}},
	{Code: "FLOW", Title: "核心业务流程", CategoryKeys: []string{"business_process"}},
	{Code: "RULE", Title: "业务规则手册", CategoryKeys: []string{"business_rule"}},
	{Code: "CONST", Title: "业务与系统约束", CategoryKeys: []string{"pain_goal"}},
}

// BuildConfirmationSheet renders the sign-off Markdown from the parsed
// catalog. It is computed server-side so clients cannot inject arbitrary
// content into the archived confirmation sheet.
func BuildConfirmationSheet(projectName string, catalog *Catalog, lockedOnly bool, date string) (string, int) {
	name := strings.TrimSpace(projectName)
	if name == "" {
		name = "未命名项目"
	}
	lines := []string{
		"# 调研确认单：" + name,
		"",
		"导出时间：" + date,
		"",
	}
	count := 0
	if catalog != nil {
		byKey := map[string]KnowledgeCatalogCategory{}
		for _, category := range catalog.Knowledge {
			byKey[category.Key] = category
		}
		for _, domain := range confirmationDomains {
			rows := []KnowledgeEntry{}
			for _, key := range domain.CategoryKeys {
				category, found := byKey[key]
				if !found {
					continue
				}
				for _, entry := range category.Entries {
					if lockedOnly && entry.Status != EntryStatusConfirmed {
						continue
					}
					rows = append(rows, entry)
				}
			}
			if len(rows) == 0 {
				continue
			}
			lines = append(lines, "## "+domain.Code+" "+domain.Title, "")
			for _, entry := range rows {
				heading := "### " + entry.ID + " " + entry.Title
				if len(entry.SourceMaterialIDs) > 0 {
					heading += " （溯源：" + strings.Join(entry.SourceMaterialIDs, "、") + "）"
				}
				lines = append(lines, strings.TrimSpace(heading))
				if strings.TrimSpace(entry.Content) != "" {
					lines = append(lines, "", entry.Content)
				}
				if strings.TrimSpace(entry.Source) != "" {
					lines = append(lines, "", "- 来源："+entry.Source)
				}
				status := entry.Status
				if strings.TrimSpace(status) == "" {
					status = EntryStatusPending
				}
				lines = append(lines, "- 状态："+status, "")
				count++
			}
		}
		if category, found := byKey["open_question"]; found {
			conflicts := []KnowledgeEntry{}
			for _, entry := range category.Entries {
				if entry.Status == EntryStatusDeprecated {
					continue
				}
				if lockedOnly && entry.Status != EntryStatusConfirmed {
					continue
				}
				conflicts = append(conflicts, entry)
			}
			if len(conflicts) > 0 {
				lines = append(lines, "## 冲突待决", "")
				for _, entry := range conflicts {
					content := strings.TrimSpace(entry.Content)
					if content == "" {
						content = "待补充"
					}
					lines = append(lines, "- "+entry.ID+" "+entry.Title+"："+content)
				}
				lines = append(lines, "")
				count += len(conflicts)
			}
		}
	}
	return strings.TrimRight(strings.Join(lines, "\n"), "\n") + "\n", count
}

// ConfirmationSheetInput names the project whose confirmation sheet should be
// created or refreshed.
type ConfirmationSheetInput struct {
	WorkspaceID pgtype.UUID
	ProjectID   pgtype.UUID
	ProjectName string
	LockedOnly  bool
	Actor       WriteActor
	Message     string
	Now         time.Time
}

// ConfirmationSheetResult reports the archived sheet document.
type ConfirmationSheetResult struct {
	Doc        DocSummary `json:"doc"`
	Created    bool       `json:"created"`
	Updated    bool       `json:"updated"`
	EntryCount int        `json:"entry_count"`
}

// WriteConfirmationSheet idempotently creates or updates the project's
// confirmation sheet in `04 复盘归档`. The document title is stable (no date),
// so repeated exports update the same doc only when its content changes and
// never pollute `02 业务知识` with non-category docs.
func WriteConfirmationSheet(ctx context.Context, store WriteStore, input ConfirmationSheetInput) (*ConfirmationSheetResult, error) {
	if !input.Actor.Human {
		return nil, &WriteError{Status: 403, Code: "forbidden", Message: "只有人可以导出调研确认单"}
	}
	if strings.TrimSpace(input.Actor.Type) == "" {
		input.Actor.Type = "member"
	}
	now := input.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	actorID := parseResultUUID(input.Actor.ID)
	actorUUIDString := util.UUIDToString(actorID)

	if err := store.LockDocTree(ctx, input.WorkspaceID); err != nil {
		return nil, fmt.Errorf("lock doc tree: %w", err)
	}
	folders, err := store.ListDocFolders(ctx, input.WorkspaceID)
	if err != nil {
		return nil, fmt.Errorf("list doc folders: %w", err)
	}
	docs, err := store.ListDocs(ctx, input.WorkspaceID)
	if err != nil {
		return nil, fmt.Errorf("list docs: %w", err)
	}
	projectID := strings.ToLower(util.UUIDToString(input.ProjectID))
	tree := locateTree(folders, docs, projectID, input.ProjectName)
	if !tree.ProjectFolder.Exists {
		return nil, &WriteError{Status: 404, Code: "not_found", Message: "project knowledge base is not initialized"}
	}
	archiveFolder := tree.Folders.Archive
	if !archiveFolder.Exists {
		created, err := store.CreateDocFolder(ctx, db.CreateDocFolderParams{
			WorkspaceID:   input.WorkspaceID,
			ParentID:      parseResultUUID(tree.ProjectFolder.ID),
			Title:         ArchiveFolderTitle,
			CreatedByType: input.Actor.Type,
			CreatedByID:   actorID,
		})
		if err != nil {
			return nil, fmt.Errorf("create archive folder: %w", err)
		}
		archiveFolder = FolderRef{
			ID:       util.UUIDToString(created.ID),
			Title:    created.Title,
			ParentID: tree.ProjectFolder.ID,
			Exists:   true,
		}
		tree.Folders.Archive = archiveFolder
	}

	catalog, err := LoadCatalog(ctx, store, input.WorkspaceID, projectID, input.ProjectName)
	if err != nil {
		return nil, err
	}
	markdown, count := BuildConfirmationSheet(input.ProjectName, catalog, input.LockedOnly, now.Format("2006-01-02"))
	if input.LockedOnly && count == 0 {
		return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "没有已确认的知识条目可推送"}
	}
	title := ConfirmationSheetTitle(input.ProjectName, input.LockedOnly)

	var existing *db.ListDocsRow
	for i := range docs {
		row := docs[i]
		if util.UUIDToString(row.FolderID) == archiveFolder.ID && row.Title == title {
			existing = &docs[i]
			break
		}
	}
	if existing == nil {
		created, err := createDocWithAudit(ctx, store, input.WorkspaceID, parseResultUUID(archiveFolder.ID),
			title, markdown, input.Actor.Type, actorID)
		if err != nil {
			return nil, fmt.Errorf("create confirmation sheet: %w", err)
		}
		return &ConfirmationSheetResult{
			Doc: summaryFromDoc(created), Created: true, EntryCount: count,
		}, nil
	}

	doc, err := store.GetDocForUpdate(ctx, db.GetDocForUpdateParams{ID: existing.ID, WorkspaceID: input.WorkspaceID})
	if err != nil {
		return nil, fmt.Errorf("load confirmation sheet: %w", err)
	}
	if doc.Content == markdown {
		return &ConfirmationSheetResult{
			Doc: summaryFromDoc(doc), EntryCount: count,
		}, nil
	}
	message := strings.TrimSpace(input.Message)
	if message == "" {
		if input.LockedOnly {
			message = "推送已锁定知识条目"
		} else {
			message = "导出调研确认单"
		}
	}
	number := doc.VersionCount + 1
	if _, err := store.InsertDocVersion(ctx, db.InsertDocVersionParams{
		DocID:        doc.ID,
		WorkspaceID:  input.WorkspaceID,
		Number:       number,
		Title:        title,
		Content:      markdown,
		AuthorType:   input.Actor.Type,
		AuthorID:     actorID,
		Message:      message,
		Action:       "edit",
		Contributors: docContributorsJSON(input.Actor.Type, actorUUIDString),
	}); err != nil {
		return nil, fmt.Errorf("insert confirmation sheet version: %w", err)
	}
	updated, err := store.UpdateDocContent(ctx, db.UpdateDocContentParams{
		Title:         title,
		Content:       markdown,
		VersionCount:  number,
		UpdatedByType: input.Actor.Type,
		UpdatedByID:   actorID,
		ID:            doc.ID,
		WorkspaceID:   input.WorkspaceID,
	})
	if err != nil {
		return nil, fmt.Errorf("update confirmation sheet: %w", err)
	}
	if err := store.InsertDocRevision(ctx, db.InsertDocRevisionParams{
		DocID:    updated.ID,
		Revision: updated.Revision,
		Content:  updated.Content,
	}); err != nil {
		return nil, fmt.Errorf("insert confirmation sheet revision: %w", err)
	}
	return &ConfirmationSheetResult{
		Doc: summaryFromDoc(updated), Updated: true, EntryCount: count,
	}, nil
}
