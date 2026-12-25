// Package requirementmgmt seeds the requirement-management defaults every
// workspace gets: the property definitions and labels a requirement item is
// marked with, the requirement-pool doc folders with their templates, and the
// saved view that lists unplanned requirements by priority.
//
// Seeding is idempotent and never overwrites what a workspace already has: a
// definition, label, folder, doc or view whose name is already taken is left
// exactly as it is, so a member's later edit survives a re-run and an existing
// workspace can be backfilled in place.
package requirementmgmt

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Names of everything seeding creates. They are the requirement model's
// vocabulary, so the client and the backfill command read them from here.
const (
	PoolFolderTitle       = "需求池"
	PRDFolderTitle        = "PRD"
	ResearchFolderTitle   = "调研"
	PRDTemplateTitle      = "PRD 模板"
	ResearchTemplateTitle = "调研记录模板"
	PoolViewName          = "需求池"
	RequirementLabelName  = "需求"
	// PoolStatusKey is the built-in status a requirement waits in until it is
	// planned; the pool view filters on it.
	PoolStatusKey = "backlog"

	requirementLabelColor = "#3b82f6"
	sourceLabelColor      = "#6b7280"

	actorTypeMember = "member"

	// issueViewDefinitionVersion is the saved-view query/display contract the
	// seeded view is written in; it matches what the server accepts today.
	issueViewDefinitionVersion = 1

	labelResourceTypeIssue = "issue"
)

// Option ids are fixed rather than generated: a seeded definition then carries
// the same value keys in every workspace, and a re-run can never produce a
// second set of options for the same property.
const (
	OptionTypeRequirement = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e01"
	OptionTypeTask        = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e02"
	OptionSourceCustomer  = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e03"
	OptionSourceInternal  = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e04"
	OptionSourceFeedback  = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e05"
	OptionSourceTicket    = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e06"
	OptionSourceOther     = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e07"
	// MULT-92: requirement kind and starting stage. The value keys are fixed
	// like the existing seeded options, so a backfill can set defaults by
	// option id without knowing the workspace's row ids.
	OptionRequirementTypeStandard    = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e08"
	OptionRequirementTypeLightweight = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e09"
	OptionStartPhaseResearch         = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0a"
	OptionStartPhaseAnalysis         = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0b"
	OptionStartPhaseDevelopment      = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0c"
	// VTX-351: requirement-layer state and confirmer. The research workbench
	// keeps its own state machine (候选 → 待确认 → 已确认 → 已排期 → 已实现,
	// plus 已拒绝), independent of the workflow status.
	OptionStateCandidate    = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0d"
	OptionStatePending      = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0e"
	OptionStateConfirmed    = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0f"
	OptionStateScheduled    = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e10"
	OptionStateImplemented  = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e11"
	OptionStateRejected     = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e12"
	OptionConfirmerCustomer = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e13"
	OptionConfirmerInternal = "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e14"
)

// MULT-92 requirement vocabulary shared with the client and the backfill.
const (
	PropertyTypeName             = "类型"
	PropertySourceName           = "来源"
	PropertyTargetVersionName    = "目标版本"
	RequirementTypePropertyName  = "需求类型"
	StartPhasePropertyName       = "起始阶段"
	RequirementTypeStandard      = "标准"
	RequirementTypeLightweight   = "轻量"
	StartPhaseResearch           = "调研"
	StartPhaseAnalysis           = "分析"
	StartPhaseDevelopment        = "研发"
	DefaultStandardStartPhase    = StartPhaseResearch
	DefaultLightweightStartPhase = StartPhaseDevelopment

	// VTX-351 requirement-layer vocabulary shared with the client.
	RequirementStatePropertyName = "需求状态"
	ConfirmerPropertyName        = "确认人"
	RequirementStateCandidate    = "候选"
	RequirementStatePending      = "待确认"
	RequirementStateConfirmed    = "已确认"
	RequirementStateScheduled    = "已排期"
	RequirementStateImplemented  = "已实现"
	RequirementStateRejected     = "已拒绝"
	ConfirmerCustomer            = "客户"
	ConfirmerInternal            = "内部"
)

type propertyOption struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
}

type propertySeed struct {
	Name        string
	Type        string
	Description string
	Icon        string
	Options     []propertyOption
}

var propertySeeds = []propertySeed{
	{
		Name:        "类型",
		Type:        "select",
		Description: "需求项或任务",
		Icon:        "layers-3",
		Options: []propertyOption{
			{ID: OptionTypeRequirement, Name: "需求", Color: requirementLabelColor},
			{ID: OptionTypeTask, Name: "任务", Color: "#6b7280"},
		},
	},
	{
		Name:        "来源",
		Type:        "select",
		Description: "需求从哪里来",
		Icon:        "megaphone",
		Options: []propertyOption{
			{ID: OptionSourceCustomer, Name: "客户", Color: sourceLabelColor},
			{ID: OptionSourceInternal, Name: "内部", Color: sourceLabelColor},
			{ID: OptionSourceFeedback, Name: "用户反馈", Color: sourceLabelColor},
			{ID: OptionSourceTicket, Name: "工单", Color: sourceLabelColor},
			{ID: OptionSourceOther, Name: "其他", Color: sourceLabelColor},
		},
	},
	{
		Name:        "目标版本",
		Type:        "text",
		Description: "计划交付的版本",
		Icon:        "milestone",
	},
	{
		Name:        RequirementLevelPropertyName,
		Type:        "select",
		Description: "L0 包需求拆 L1 Feature/Story，L1 拆 L2 Task（L2 非需求）",
		Icon:        "layers",
		Options: []propertyOption{
			{ID: OptionLevelEpic, Name: requirementLevelLabels[LevelEpic], Color: requirementLabelColor},
			{ID: OptionLevelFeatureStory, Name: requirementLevelLabels[LevelFeatureStory], Color: "#0ea5e9"},
			{ID: OptionLevelTask, Name: requirementLevelLabels[LevelTask], Color: "#6b7280"},
		},
	},
	{
		Name:        RequirementTypePropertyName,
		Type:        "select",
		Description: "标准需求走完整调研/分析/研发流程；轻量需求从起始阶段直接进入研发",
		Icon:        "workflow",
		Options: []propertyOption{
			{ID: OptionRequirementTypeStandard, Name: RequirementTypeStandard, Color: requirementLabelColor},
			{ID: OptionRequirementTypeLightweight, Name: RequirementTypeLightweight, Color: "#f59e0b"},
		},
	},
	{
		Name:        StartPhasePropertyName,
		Type:        "select",
		Description: "轻量需求的起始阶段（默认研发）；标准需求默认调研",
		Icon:        "flag",
		Options: []propertyOption{
			{ID: OptionStartPhaseResearch, Name: StartPhaseResearch, Color: sourceLabelColor},
			{ID: OptionStartPhaseAnalysis, Name: StartPhaseAnalysis, Color: sourceLabelColor},
			{ID: OptionStartPhaseDevelopment, Name: StartPhaseDevelopment, Color: sourceLabelColor},
		},
	},
	{
		Name:        RequirementStatePropertyName,
		Type:        "select",
		Description: "需求层状态：候选 → 待确认 → 已确认 → 已排期 → 已实现，或已拒绝",
		Icon:        "list-checks",
		Options: []propertyOption{
			{ID: OptionStateCandidate, Name: RequirementStateCandidate, Color: requirementLabelColor},
			{ID: OptionStatePending, Name: RequirementStatePending, Color: sourceLabelColor},
			{ID: OptionStateConfirmed, Name: RequirementStateConfirmed, Color: sourceLabelColor},
			{ID: OptionStateScheduled, Name: RequirementStateScheduled, Color: sourceLabelColor},
			{ID: OptionStateImplemented, Name: RequirementStateImplemented, Color: "#10b981"},
			{ID: OptionStateRejected, Name: RequirementStateRejected, Color: "#6b7280"},
		},
	},
	{
		Name:        ConfirmerPropertyName,
		Type:        "select",
		Description: "确认需求的一方：客户或内部",
		Icon:        "user-check",
		Options: []propertyOption{
			{ID: OptionConfirmerCustomer, Name: ConfirmerCustomer, Color: sourceLabelColor},
			{ID: OptionConfirmerInternal, Name: ConfirmerInternal, Color: sourceLabelColor},
		},
	},
}

type labelSeed struct {
	Name  string
	Color string
}

// The requirement label is what marks an issue as a requirement item and what
// the pool view filters on; the source labels are the fallback vocabulary for
// workspaces whose members never fill the 来源 property.
var labelSeeds = []labelSeed{
	{Name: RequirementLabelName, Color: requirementLabelColor},
	{Name: "来源:客户", Color: sourceLabelColor},
	{Name: "来源:内部", Color: sourceLabelColor},
	{Name: "来源:用户反馈", Color: sourceLabelColor},
	{Name: "来源:工单", Color: sourceLabelColor},
	{Name: "来源:其他", Color: sourceLabelColor},
}

type docSeed struct {
	Title   string
	Folder  string
	Content string
}

var docSeeds = []docSeed{
	{
		Title:  PRDTemplateTitle,
		Folder: PRDFolderTitle,
		Content: `# [需求名称] PRD

- 需求项：<!-- mention://issue/<需求项 Issue ID> -->
- 依据（原始调研）：<!-- mention://doc/<调研 Doc ID> -->

## 背景与目标

<!-- 为什么要做，解决什么问题，目标是什么 -->

## 用户场景

<!-- 目标用户、触发条件、主要流程 -->

## 范围

- In scope：
- Out of scope：

## 验收标准

- [ ] 标准 1
- [ ] 标准 2

<!-- 每条验收标准旁可 mention 覆盖它的子任务 Issue -->

## 关联需求项

<!-- mention://issue/<需求项 Issue ID>，需求项下挂全部子任务 -->

## 决策记录

<!-- 关键取舍与原因，日期 + 决策人 -->

## 变更历史

<!-- 版本 / 日期 / 变更摘要；正文迭代不改写原始调研 -->
`,
	},
	{
		Title:  ResearchTemplateTitle,
		Folder: ResearchFolderTitle,
		Content: `# [调研主题] 原始调研记录

- 来源：<!-- 客户 / 内部 / 用户反馈 / 工单 / 公开资料 -->
- 时间：
- 样本或范围：<!-- 样本量、用户群、时间跨度 -->
- 原始链接：<!-- 访谈记录、问卷、埋点报表、工单、外部文档等 -->
- 支撑的 PRD：<!-- mention://doc/<PRD Doc ID>，可多个 -->

## 原始摘录

<!-- 尽量保留原文与出处，不加工、不改写 -->

## 关键发现

<!-- 从原始资料中提炼的事实性结论 -->

## 结论摘要

<!-- 对需求决策的支撑结论 -->

## 可信度与局限

<!-- 样本偏差、数据缺口、未验证假设 -->
`,
	},
}

// Store is the slice of the generated query set seeding needs.
type Store interface {
	LockDocTree(ctx context.Context, workspaceID pgtype.UUID) error
	ListIssueProperties(ctx context.Context, arg db.ListIssuePropertiesParams) ([]db.IssueProperty, error)
	CreateIssueProperty(ctx context.Context, arg db.CreateIssuePropertyParams) (db.IssueProperty, error)
	ListLabels(ctx context.Context, arg db.ListLabelsParams) ([]db.ListLabelsRow, error)
	CreateLabel(ctx context.Context, arg db.CreateLabelParams) (db.IssueLabel, error)
	ListDocFolders(ctx context.Context, workspaceID pgtype.UUID) ([]db.DocFolder, error)
	CreateDocFolder(ctx context.Context, arg db.CreateDocFolderParams) (db.DocFolder, error)
	ListDocs(ctx context.Context, workspaceID pgtype.UUID) ([]db.ListDocsRow, error)
	CreateDoc(ctx context.Context, arg db.CreateDocParams) (db.Doc, error)
	InsertDocVersion(ctx context.Context, arg db.InsertDocVersionParams) (db.DocVersion, error)
	InsertDocRevision(ctx context.Context, arg db.InsertDocRevisionParams) error
	ListAllIssueViewsForUser(ctx context.Context, arg db.ListAllIssueViewsForUserParams) ([]db.IssueView, error)
	CreateIssueView(ctx context.Context, arg db.CreateIssueViewParams) (db.IssueView, error)
}

var _ Store = (*db.Queries)(nil)

// Ensure seeds the requirement-management defaults of one workspace. ownerID
// is the member the seeded folders, docs and view belong to: the workspace
// owner at creation time, or the owner a backfill pass found.
//
// It runs inside the caller's transaction and takes the doc-tree lock first,
// so a concurrent create and backfill cannot both seed the same workspace.
func Ensure(ctx context.Context, q Store, workspaceID, ownerID pgtype.UUID) error {
	if err := q.LockDocTree(ctx, workspaceID); err != nil {
		return fmt.Errorf("lock doc tree: %w", err)
	}
	if err := ensureProperties(ctx, q, workspaceID); err != nil {
		return err
	}
	requirementLabelID, err := ensureLabels(ctx, q, workspaceID)
	if err != nil {
		return err
	}
	if err := ensureDocTree(ctx, q, workspaceID, ownerID); err != nil {
		return err
	}
	return ensurePoolView(ctx, q, workspaceID, ownerID, requirementLabelID)
}

// sameName compares catalog names the way a member reads them, so a workspace
// that already has "类型" is not seeded a second "类型".
func sameName(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
}

func ensureProperties(ctx context.Context, q Store, workspaceID pgtype.UUID) error {
	existing, err := q.ListIssueProperties(ctx, db.ListIssuePropertiesParams{
		WorkspaceID:     workspaceID,
		IncludeArchived: true,
	})
	if err != nil {
		return fmt.Errorf("list issue properties: %w", err)
	}
	for _, seed := range propertySeeds {
		if hasName(existing, func(p db.IssueProperty) string { return p.Name }, seed.Name) {
			continue
		}
		config, err := propertyConfig(seed.Options)
		if err != nil {
			return fmt.Errorf("encode %q config: %w", seed.Name, err)
		}
		if _, err := q.CreateIssueProperty(ctx, db.CreateIssuePropertyParams{
			WorkspaceID: workspaceID,
			Name:        seed.Name,
			Type:        seed.Type,
			Description: seed.Description,
			Icon:        seed.Icon,
			Config:      config,
		}); err != nil {
			return fmt.Errorf("create property %q: %w", seed.Name, err)
		}
	}
	return nil
}

func hasName[T any](rows []T, name func(T) string, want string) bool {
	for _, row := range rows {
		if sameName(name(row), want) {
			return true
		}
	}
	return false
}

func propertyConfig(options []propertyOption) ([]byte, error) {
	if len(options) == 0 {
		return []byte(`{}`), nil
	}
	return json.Marshal(struct {
		Options []propertyOption `json:"options"`
	}{Options: options})
}

// ensureLabels seeds the issue labels and returns the id of the requirement
// label, which the pool view filters on.
func ensureLabels(ctx context.Context, q Store, workspaceID pgtype.UUID) (pgtype.UUID, error) {
	existing, err := q.ListLabels(ctx, db.ListLabelsParams{
		WorkspaceID:  workspaceID,
		ResourceType: labelResourceTypeIssue,
	})
	if err != nil {
		return pgtype.UUID{}, fmt.Errorf("list labels: %w", err)
	}
	var requirementLabelID pgtype.UUID
	for _, seed := range labelSeeds {
		found := false
		for _, row := range existing {
			if !sameName(row.Name, seed.Name) {
				continue
			}
			found = true
			if seed.Name == RequirementLabelName {
				requirementLabelID = row.ID
			}
		}
		if found {
			continue
		}
		created, err := q.CreateLabel(ctx, db.CreateLabelParams{
			WorkspaceID:  workspaceID,
			ResourceType: labelResourceTypeIssue,
			Name:         seed.Name,
			Color:        seed.Color,
		})
		if err != nil {
			return pgtype.UUID{}, fmt.Errorf("create label %q: %w", seed.Name, err)
		}
		if seed.Name == RequirementLabelName {
			requirementLabelID = created.ID
		}
	}
	if !requirementLabelID.Valid {
		return pgtype.UUID{}, fmt.Errorf("requirement label %q is missing after seeding", RequirementLabelName)
	}
	return requirementLabelID, nil
}

func ensureDocTree(ctx context.Context, q Store, workspaceID, ownerID pgtype.UUID) error {
	folders, err := q.ListDocFolders(ctx, workspaceID)
	if err != nil {
		return fmt.Errorf("list doc folders: %w", err)
	}
	root, err := ensureFolder(ctx, q, workspaceID, ownerID, folders, PoolFolderTitle, pgtype.UUID{})
	if err != nil {
		return err
	}
	folderIDs := map[string]pgtype.UUID{PoolFolderTitle: root.ID}
	for _, title := range []string{PRDFolderTitle, ResearchFolderTitle} {
		child, err := ensureFolder(ctx, q, workspaceID, ownerID, folders, title, root.ID)
		if err != nil {
			return err
		}
		folderIDs[title] = child.ID
	}

	docs, err := q.ListDocs(ctx, workspaceID)
	if err != nil {
		return fmt.Errorf("list docs: %w", err)
	}
	for _, seed := range docSeeds {
		folderID := folderIDs[seed.Folder]
		exists := false
		for _, d := range docs {
			if d.FolderID == folderID && sameName(d.Title, seed.Title) {
				exists = true
				break
			}
		}
		if exists {
			continue
		}
		if err := createTemplateDoc(ctx, q, workspaceID, ownerID, folderID, seed); err != nil {
			return err
		}
	}
	return nil
}

// ensureFolder returns the folder titled title under parentID, creating it when
// the workspace has none. The listing is the workspace's whole folder tree, so
// a folder of the same name elsewhere in the tree is not reused.
func ensureFolder(
	ctx context.Context,
	q Store,
	workspaceID, ownerID pgtype.UUID,
	folders []db.DocFolder,
	title string,
	parentID pgtype.UUID,
) (db.DocFolder, error) {
	for _, folder := range folders {
		if sameName(folder.Title, title) && folder.ParentID == parentID {
			return folder, nil
		}
	}
	created, err := q.CreateDocFolder(ctx, db.CreateDocFolderParams{
		WorkspaceID:   workspaceID,
		ParentID:      parentID,
		Title:         title,
		CreatedByType: actorTypeMember,
		CreatedByID:   ownerID,
	})
	if err != nil {
		return db.DocFolder{}, fmt.Errorf("create doc folder %q: %w", title, err)
	}
	return created, nil
}

// createTemplateDoc writes a template the way the doc API writes a new doc: the
// row, its first snapshot, and the revision the editor merges against.
func createTemplateDoc(
	ctx context.Context,
	q Store,
	workspaceID, ownerID, folderID pgtype.UUID,
	seed docSeed,
) error {
	doc, err := q.CreateDoc(ctx, db.CreateDocParams{
		WorkspaceID: workspaceID,
		FolderID:    folderID,
		Title:       seed.Title,
		Content:     seed.Content,
		AuthorType:  actorTypeMember,
		AuthorID:    ownerID,
	})
	if err != nil {
		return fmt.Errorf("create doc %q: %w", seed.Title, err)
	}
	contributors, err := json.Marshal([]struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	}{{Type: actorTypeMember, ID: uuid.UUID(ownerID.Bytes).String()}})
	if err != nil {
		return fmt.Errorf("encode %q contributors: %w", seed.Title, err)
	}
	if _, err := q.InsertDocVersion(ctx, db.InsertDocVersionParams{
		DocID:        doc.ID,
		WorkspaceID:  workspaceID,
		Number:       1,
		Title:        doc.Title,
		Content:      doc.Content,
		AuthorType:   actorTypeMember,
		AuthorID:     ownerID,
		Action:       "create",
		Contributors: contributors,
	}); err != nil {
		return fmt.Errorf("create doc version %q: %w", seed.Title, err)
	}
	if err := q.InsertDocRevision(ctx, db.InsertDocRevisionParams{
		DocID:    doc.ID,
		Revision: doc.Revision,
		Content:  doc.Content,
	}); err != nil {
		return fmt.Errorf("create doc revision %q: %w", seed.Title, err)
	}
	return nil
}

func ensurePoolView(
	ctx context.Context,
	q Store,
	workspaceID, ownerID, requirementLabelID pgtype.UUID,
) error {
	views, err := q.ListAllIssueViewsForUser(ctx, db.ListAllIssueViewsForUserParams{
		WorkspaceID: workspaceID,
		OwnerID:     ownerID,
	})
	if err != nil {
		return fmt.Errorf("list saved views: %w", err)
	}
	if hasName(views, func(v db.IssueView) string { return v.Name }, PoolViewName) {
		return nil
	}
	query, err := json.Marshal(map[string]any{
		"labelFilters":  []string{uuid.UUID(requirementLabelID.Bytes).String()},
		"statusFilters": []string{PoolStatusKey},
	})
	if err != nil {
		return fmt.Errorf("encode pool view query: %w", err)
	}
	display, err := json.Marshal(map[string]any{
		"sortBy":        "priority",
		"sortDirection": "asc",
		"viewMode":      "table",
	})
	if err != nil {
		return fmt.Errorf("encode pool view display: %w", err)
	}
	if _, err := q.CreateIssueView(ctx, db.CreateIssueViewParams{
		WorkspaceID:       workspaceID,
		OwnerID:           ownerID,
		Name:              PoolViewName,
		ScopeType:         "workspace",
		Visibility:        "workspace",
		DefinitionVersion: issueViewDefinitionVersion,
		Query:             query,
		Display:           display,
	}); err != nil {
		return fmt.Errorf("create pool view: %w", err)
	}
	return nil
}
