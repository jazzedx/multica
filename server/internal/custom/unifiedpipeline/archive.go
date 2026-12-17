package unifiedpipeline

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// ArchiveFolderSettingKey is the workspace.settings key an admin sets to point
// archive docs at a different doc folder. Missing or malformed values fall
// back to the seeded requirement-pool tree.
const ArchiveFolderSettingKey = "unified_archive_folder"

// ArchiveStore is the slice of generated queries the archive writer needs.
type ArchiveStore interface {
	GetWorkspace(ctx context.Context, id pgtype.UUID) (db.Workspace, error)
	ListIssueStatusEntries(ctx context.Context, arg db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error)
	ListChildIssues(ctx context.Context, parentID pgtype.UUID) ([]db.Issue, error)
	ListCommentsForIssue(ctx context.Context, arg db.ListCommentsForIssueParams) ([]db.Comment, error)
	GetDoc(ctx context.Context, arg db.GetDocParams) (db.Doc, error)
	LockDocTree(ctx context.Context, workspaceID pgtype.UUID) error
	ListDocFolders(ctx context.Context, workspaceID pgtype.UUID) ([]db.DocFolder, error)
	CreateDocFolder(ctx context.Context, arg db.CreateDocFolderParams) (db.DocFolder, error)
	ListDocs(ctx context.Context, workspaceID pgtype.UUID) ([]db.ListDocsRow, error)
	CreateDoc(ctx context.Context, arg db.CreateDocParams) (db.Doc, error)
	InsertDocVersion(ctx context.Context, arg db.InsertDocVersionParams) (db.DocVersion, error)
	InsertDocRevision(ctx context.Context, arg db.InsertDocRevisionParams) error
}

var _ ArchiveStore = (*db.Queries)(nil)

// Tx is the commit/rollback half of pgx.Tx the writer needs.
type Tx interface {
	Commit(ctx context.Context) error
	Rollback(ctx context.Context) error
}

// Transactor opens the one transaction that holds the doc, its version and its
// revision together.
type Transactor interface {
	Begin(ctx context.Context) (ArchiveStore, Tx, error)
}

// ArchiveInput describes the issue write that may have entered the terminal
// column. The upstream adapter supplies the workflow name and identifier.
type ArchiveInput struct {
	WorkspaceID  pgtype.UUID
	PrevStatus   string
	Issue        db.Issue
	WorkflowName string
	IssuePrefix  string
	AuthorType   string
	AuthorID     pgtype.UUID
	// ProjectID/ProjectTitle are set by the adapter when the archived issue
	// belongs to a project. Project archives land in that project's knowledge
	// base `04 复盘归档`; legacy issues without a project keep the workspace
	// folder below. Titles mirror custom/knowledgebase conventions without
	// importing that package, so the two custom packages stay decoupled.
	ProjectID    pgtype.UUID
	ProjectTitle string
}

const (
	defaultArchiveParentFolder = "需求池"
	defaultArchiveFolder       = "知识沉淀"
	archiveCommentLimit        = 100000

	// Project knowledge-base folder titles (MULT-83/96 convention).
	projectKBRootFolder     = "项目知识库"
	projectArchiveSubfolder = "04 复盘归档"
)

var (
	gateMarkerPattern     = regexp.MustCompile(`<!--\s*pipeline:gate\s+gate=([^\s]+)\s*-->`)
	artifactMarkerPattern = regexp.MustCompile(`<!--\s*pipeline:artifact\s+stage=([^\s]+)(?:\s+kind=([A-Za-z0-9_-]+))?\s*-->`)
	markerIDPattern       = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	docMentionPattern     = regexp.MustCompile(`mention://doc/([^)\s]+)`)
	docMentionLinkPattern = regexp.MustCompile(`\[([^\]]*)\]\(mention://doc/([^)\s]+)\)`)
)

// ResolveArchiveFolderDestination reads the configured logical folder from
// workspace.settings, falling back to the seeded requirement-pool tree. A
// partial or malformed value only overrides the fields it supplies.
func ResolveArchiveFolderDestination(settings []byte) ArchiveFolderDestination {
	dest := ArchiveFolderDestination{ParentTitle: defaultArchiveParentFolder, Title: defaultArchiveFolder}
	if len(settings) == 0 {
		return dest
	}
	var all map[string]json.RawMessage
	if err := json.Unmarshal(settings, &all); err != nil {
		return dest
	}
	raw, ok := all[ArchiveFolderSettingKey]
	if !ok {
		return dest
	}
	var configured ArchiveFolderDestination
	if err := json.Unmarshal(raw, &configured); err != nil {
		return dest
	}
	if strings.TrimSpace(configured.ParentTitle) != "" {
		dest.ParentTitle = configured.ParentTitle
	}
	if strings.TrimSpace(configured.Title) != "" {
		dest.Title = configured.Title
	}
	return dest
}

// ProjectArchiveDestination resolves the knowledge-base folder for a project
// archive: `<项目名> (<projectId>) / 04 复盘归档` under `项目知识库`. It mirrors
// knowledgebase.ProjectFolderTitle / ArchiveFolderTitle so archives reuse the
// project tree the research and docs workbenches read through LoadCatalog.
func ProjectArchiveDestination(projectTitle, projectID string) ArchiveFolderDestination {
	name := strings.TrimSpace(projectTitle)
	if name == "" {
		name = "未命名项目"
	}
	return ArchiveFolderDestination{
		ParentTitle: fmt.Sprintf("%s (%s)", name, strings.TrimSpace(projectID)),
		Title:       projectArchiveSubfolder,
	}
}

func validMarkerID(value string) string {
	if markerIDPattern.MatchString(value) {
		return value
	}
	return ""
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

// readArchiveMarkers mirrors dispatch/markers.ts for the two markers the
// archive reads: approved gates and stage artifacts. Comments are read in
// posting order; instruction comments that quote the format do not register
// artifacts.
func readArchiveMarkers(comments []db.Comment) ([]string, []StepArtifact) {
	ordered := append([]db.Comment(nil), comments...)
	sort.SliceStable(ordered, func(i, j int) bool {
		return ordered[i].CreatedAt.Time.Before(ordered[j].CreatedAt.Time)
	})
	var gates []string
	var artifacts []StepArtifact
	for _, comment := range ordered {
		content := comment.Content
		if !strings.Contains(content, "<!--") {
			continue
		}
		for _, match := range gateMarkerPattern.FindAllStringSubmatch(content, -1) {
			gate := validMarkerID(match[1])
			if gate != "" && !containsString(gates, gate) {
				gates = append(gates, gate)
			}
		}
		if strings.Contains(content, "pipeline:instruction") {
			continue
		}
		for _, match := range artifactMarkerPattern.FindAllStringSubmatchIndex(content, -1) {
			step := validMarkerID(content[match[2]:match[3]])
			if step == "" {
				continue
			}
			artifact := StepArtifact{Step: step, Title: step}
			if doc := docMentionLinkPattern.FindStringSubmatch(content[match[0]:]); doc != nil {
				artifact.Title = doc[1]
				artifact.DocID = doc[2]
			}
			if match[4] >= 0 {
				artifact.Kind = content[match[4]:match[5]]
			}
			artifacts = append(artifacts, artifact)
		}
	}
	return gates, artifacts
}

// prdContent locates the PRD body from the root issue's description or the
// artifact marked as the PRD. An absent or unreadable PRD leaves an empty body:
// the archive still renders with zero acceptance criteria.
func prdContent(ctx context.Context, q ArchiveStore, wsID pgtype.UUID, root db.Issue, artifacts []StepArtifact) string {
	docID := ""
	if root.Description.Valid {
		if match := docMentionPattern.FindStringSubmatch(root.Description.String); match != nil {
			docID = match[1]
		}
	}
	if docID == "" {
		for _, artifact := range artifacts {
			if artifact.Kind == "prd" || strings.EqualFold(artifact.Title, "PRD") {
				docID = artifact.DocID
				break
			}
		}
	}
	if docID == "" {
		return ""
	}
	id, err := util.ParseUUID(docID)
	if err != nil {
		return ""
	}
	doc, err := q.GetDoc(ctx, db.GetDocParams{ID: id, WorkspaceID: wsID})
	if err != nil {
		return ""
	}
	return doc.Content
}

func archiveIssueFromDB(issue db.Issue, categories map[string]string, prefix string) ArchiveIssue {
	return ArchiveIssue{
		ID:             util.UUIDToString(issue.ID),
		Identifier:     prefix + "-" + strconv.Itoa(int(issue.Number)),
		Title:          issue.Title,
		ParentID:       util.UUIDToString(issue.ParentIssueID),
		Status:         issue.Status,
		StatusCategory: categories[issue.Status],
	}
}

func loadArchiveTree(ctx context.Context, q ArchiveStore, root db.Issue, categories map[string]string, prefix string) (ArchiveRequirementTree, error) {
	tree := ArchiveRequirementTree{Root: archiveIssueFromDB(root, categories, prefix)}
	features, err := q.ListChildIssues(ctx, root.ID)
	if err != nil {
		return tree, fmt.Errorf("list archive features: %w", err)
	}
	for _, feature := range features {
		tree.Features = append(tree.Features, archiveIssueFromDB(feature, categories, prefix))
		requirements, err := q.ListChildIssues(ctx, feature.ID)
		if err != nil {
			return tree, fmt.Errorf("list archive requirements: %w", err)
		}
		for _, requirement := range requirements {
			tree.Requirements = append(tree.Requirements, archiveIssueFromDB(requirement, categories, prefix))
			tasks, err := q.ListChildIssues(ctx, requirement.ID)
			if err != nil {
				return tree, fmt.Errorf("list archive tasks: %w", err)
			}
			for _, task := range tasks {
				tree.Tasks = append(tree.Tasks, archiveIssueFromDB(task, categories, prefix))
			}
		}
	}
	return tree, nil
}

func resolveArchiveFolder(ctx context.Context, q ArchiveStore, wsID pgtype.UUID, dest ArchiveFolderDestination, authorType string, authorID pgtype.UUID) (pgtype.UUID, error) {
	folders, err := q.ListDocFolders(ctx, wsID)
	if err != nil {
		return pgtype.UUID{}, fmt.Errorf("list doc folders: %w", err)
	}
	var parentID pgtype.UUID
	for _, folder := range folders {
		if !folder.ParentID.Valid && folder.Title == dest.ParentTitle {
			parentID = folder.ID
			break
		}
	}
	if !parentID.Valid {
		parent, err := q.CreateDocFolder(ctx, db.CreateDocFolderParams{
			WorkspaceID:   wsID,
			ParentID:      pgtype.UUID{},
			Title:         dest.ParentTitle,
			CreatedByType: authorType,
			CreatedByID:   authorID,
		})
		if err != nil {
			return pgtype.UUID{}, fmt.Errorf("create archive parent folder %q: %w", dest.ParentTitle, err)
		}
		parentID = parent.ID
	}
	for _, folder := range folders {
		if folder.ParentID == parentID && folder.Title == dest.Title {
			return folder.ID, nil
		}
	}
	child, err := q.CreateDocFolder(ctx, db.CreateDocFolderParams{
		WorkspaceID:   wsID,
		ParentID:      parentID,
		Title:         dest.Title,
		CreatedByType: authorType,
		CreatedByID:   authorID,
	})
	if err != nil {
		return pgtype.UUID{}, fmt.Errorf("create archive folder %q: %w", dest.Title, err)
	}
	return child.ID, nil
}

// resolveProjectArchiveFolder walks the project knowledge-base tree
// `项目知识库 / <项目名> (<id>) / 04 复盘归档`, creating missing folders. It
// reuses the project folder title emitted by ProjectArchiveDestination, so
// archives land where LoadCatalog reads them back.
func resolveProjectArchiveFolder(ctx context.Context, q ArchiveStore, wsID pgtype.UUID, dest ArchiveFolderDestination, authorType string, authorID pgtype.UUID) (pgtype.UUID, error) {
	folders, err := q.ListDocFolders(ctx, wsID)
	if err != nil {
		return pgtype.UUID{}, fmt.Errorf("list doc folders: %w", err)
	}
	find := func(parentID pgtype.UUID, title string) (pgtype.UUID, bool) {
		for _, folder := range folders {
			if folder.Title == title && folder.ParentID == parentID {
				return folder.ID, true
			}
		}
		return pgtype.UUID{}, false
	}
	create := func(parentID pgtype.UUID, title string) (pgtype.UUID, error) {
		folder, err := q.CreateDocFolder(ctx, db.CreateDocFolderParams{
			WorkspaceID:   wsID,
			ParentID:      parentID,
			Title:         title,
			CreatedByType: authorType,
			CreatedByID:   authorID,
		})
		if err != nil {
			return pgtype.UUID{}, fmt.Errorf("create project archive folder %q: %w", title, err)
		}
		folders = append(folders, folder)
		return folder.ID, nil
	}

	rootID, ok := find(pgtype.UUID{}, projectKBRootFolder)
	if !ok {
		rootID, err = create(pgtype.UUID{}, projectKBRootFolder)
		if err != nil {
			return pgtype.UUID{}, err
		}
	}
	projectID, ok := find(rootID, dest.ParentTitle)
	if !ok {
		projectID, err = create(rootID, dest.ParentTitle)
		if err != nil {
			return pgtype.UUID{}, err
		}
	}
	archiveID, ok := find(projectID, dest.Title)
	if !ok {
		archiveID, err = create(projectID, dest.Title)
		if err != nil {
			return pgtype.UUID{}, err
		}
	}
	return archiveID, nil
}

func archiveContributorsJSON(authorType, authorID string) []byte {
	encoded, err := json.Marshal([]struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	}{{Type: authorType, ID: authorID}})
	if err != nil {
		return []byte("[]")
	}
	return encoded
}

func shouldArchive(in ArchiveInput) bool {
	return in.WorkflowName == WorkflowName &&
		in.Issue.Status == ArchivedStatusKey &&
		in.PrevStatus != ArchivedStatusKey &&
		!in.Issue.ParentIssueID.Valid
}

// ArchiveOnTerminal writes one archive doc when a root requirement enters the
// unified pipeline's terminal column. It reports whether a doc was written.
// The doc, its first version and its revision share one transaction, and a
// same-titled doc already in the target folder wins over a second write.
func ArchiveOnTerminal(ctx context.Context, starter Transactor, in ArchiveInput) (bool, error) {
	if !shouldArchive(in) {
		return false, nil
	}
	store, tx, err := starter.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("begin archive doc: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback(ctx)
		}
	}()

	workspace, err := store.GetWorkspace(ctx, in.WorkspaceID)
	if err != nil {
		return false, fmt.Errorf("load archive workspace: %w", err)
	}
	dest := ResolveArchiveFolderDestination(workspace.Settings)
	// A project-scoped archive lands in that project's knowledge base; legacy
	// issues without a project keep the workspace-level configured folder.
	projectArchive := in.ProjectID.Valid
	if projectArchive {
		dest = ProjectArchiveDestination(in.ProjectTitle, util.UUIDToString(in.ProjectID))
	}

	statuses, err := store.ListIssueStatusEntries(ctx, db.ListIssueStatusEntriesParams{WorkspaceID: in.WorkspaceID})
	if err != nil {
		return false, fmt.Errorf("list issue statuses: %w", err)
	}
	categories := make(map[string]string, len(statuses))
	for _, status := range statuses {
		categories[status.Key] = status.Category
	}

	tree, err := loadArchiveTree(ctx, store, in.Issue, categories, in.IssuePrefix)
	if err != nil {
		return false, err
	}
	comments, err := store.ListCommentsForIssue(ctx, db.ListCommentsForIssueParams{
		IssueID:     in.Issue.ID,
		WorkspaceID: in.WorkspaceID,
		Limit:       archiveCommentLimit,
	})
	if err != nil {
		return false, fmt.Errorf("list archive comments: %w", err)
	}
	gates, artifacts := readArchiveMarkers(comments)
	archiveInput := ArchiveDocInput{
		Tree:          tree,
		Artifacts:     artifacts,
		ApprovedGates: gates,
		PRDContent:    prdContent(ctx, store, in.WorkspaceID, in.Issue, artifacts),
	}
	docs := []ArchiveDoc{BuildArchiveDoc(archiveInput, dest)}
	if ReadArchiveConfirmations(gates).Complete {
		dual := BuildDualArchiveDocs(archiveInput, dest)
		docs = []ArchiveDoc{dual.Business, dual.Engineering}
	}

	if err := store.LockDocTree(ctx, in.WorkspaceID); err != nil {
		return false, fmt.Errorf("lock doc tree: %w", err)
	}
	var folderID pgtype.UUID
	if projectArchive {
		folderID, err = resolveProjectArchiveFolder(ctx, store, in.WorkspaceID, dest, in.AuthorType, in.AuthorID)
	} else {
		folderID, err = resolveArchiveFolder(ctx, store, in.WorkspaceID, dest, in.AuthorType, in.AuthorID)
	}
	if err != nil {
		return false, err
	}
	existingDocs, err := store.ListDocs(ctx, in.WorkspaceID)
	if err != nil {
		return false, fmt.Errorf("list docs: %w", err)
	}
	existingTitles := make(map[string]bool, len(existingDocs))
	for _, existing := range existingDocs {
		if existing.FolderID == folderID {
			existingTitles[existing.Title] = true
		}
	}
	pending := make([]ArchiveDoc, 0, len(docs))
	for _, doc := range docs {
		if !existingTitles[doc.Title] {
			pending = append(pending, doc)
		}
	}
	if len(pending) == 0 {
		if err := tx.Commit(ctx); err != nil {
			return false, fmt.Errorf("commit archive skip: %w", err)
		}
		committed = true
		return false, nil
	}

	authorID := util.UUIDToString(in.AuthorID)
	for _, doc := range pending {
		created, err := store.CreateDoc(ctx, db.CreateDocParams{
			WorkspaceID: in.WorkspaceID,
			FolderID:    folderID,
			Title:       doc.Title,
			Content:     doc.Content,
			AuthorType:  in.AuthorType,
			AuthorID:    in.AuthorID,
		})
		if err != nil {
			return false, fmt.Errorf("create archive doc: %w", err)
		}
		if _, err := store.InsertDocVersion(ctx, db.InsertDocVersionParams{
			DocID:        created.ID,
			WorkspaceID:  in.WorkspaceID,
			Number:       1,
			Title:        created.Title,
			Content:      created.Content,
			AuthorType:   in.AuthorType,
			AuthorID:     in.AuthorID,
			Action:       "create",
			IssueID:      in.Issue.ID,
			Contributors: archiveContributorsJSON(in.AuthorType, authorID),
		}); err != nil {
			return false, fmt.Errorf("create archive doc version: %w", err)
		}
		if err := store.InsertDocRevision(ctx, db.InsertDocRevisionParams{
			DocID:    created.ID,
			Revision: created.Revision,
			Content:  created.Content,
		}); err != nil {
			return false, fmt.Errorf("create archive doc revision: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("commit archive doc: %w", err)
	}
	committed = true
	return true, nil
}
