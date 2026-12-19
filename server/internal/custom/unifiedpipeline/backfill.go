package unifiedpipeline

import (
	"context"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Names of the two retired pipelines and their projects. They are literals on
// purpose: this migration outlives the seed packages it reads, so retiring
// them must not break the backfill.
const (
	legacyStationWorkflowName = "人机协作研发流水线"
	legacyStationProjectTitle = "人机协作研发流水线"
	legacyDevWorkflowName     = "AI 研发流水线"
	legacyDevProjectTitle     = "AI 研发流水线"
)

// issuePageSize bounds one ListIssues read. All pages are read before any
// issue is moved, so re-pointing a project cannot shift a later page.
const issuePageSize = 500

// BackfillResult counts what one backfill pass did.
type BackfillResult struct {
	// Workspaces is every workspace the pass looked at.
	Workspaces int
	// Seeded is how many workspaces were migrated successfully.
	Seeded int
	// Skipped is how many had no owner member to attribute the seed to.
	Skipped int
}

// target is one workspace to migrate and the member its gates belong to.
// OwnerID is invalid when the workspace has no owner.
type target struct {
	WorkspaceID pgtype.UUID
	OwnerID     pgtype.UUID
}

// listTargetsSQL reads every workspace that is not already being deleted, with
// its oldest owner. A workspace without an owner is still listed so the pass
// can report it as skipped instead of silently ignoring it.
const listTargetsSQL = `
SELECT w.id,
       (SELECT m.user_id
          FROM member m
         WHERE m.workspace_id = w.id AND m.role = 'owner'
         ORDER BY m.created_at, m.id
         LIMIT 1)
  FROM workspace w
 WHERE w.deletion_pending_at IS NULL
 ORDER BY w.id`

// backfillStore is the seed store plus the two reads and one write the status
// migration needs. Both db.Queries and the in-memory test store satisfy it.
type backfillStore interface {
	Store
	UpdateIssueWorkflow(ctx context.Context, arg db.UpdateIssueWorkflowParams) (db.IssueWorkflow, error)
	ListIssues(ctx context.Context, arg db.ListIssuesParams) ([]db.ListIssuesRow, error)
	UpdateIssue(ctx context.Context, arg db.UpdateIssueParams) (db.Issue, error)
}

// Backfill migrates every existing workspace onto the unified pipeline. Each
// workspace is handled in its own transaction, so one failure leaves the
// workspaces before it committed. A second pass writes nothing: moved issues
// are no longer in a legacy project.
func Backfill(ctx context.Context, pool *pgxpool.Pool) (BackfillResult, error) {
	targets, err := listTargets(ctx, pool)
	if err != nil {
		return BackfillResult{}, err
	}
	return seedTargets(ctx, targets, func(ctx context.Context, t target) error {
		return seedWorkspace(ctx, pool, t)
	})
}

func listTargets(ctx context.Context, pool *pgxpool.Pool) ([]target, error) {
	rows, err := pool.Query(ctx, listTargetsSQL)
	if err != nil {
		return nil, fmt.Errorf("list workspaces to backfill: %w", err)
	}
	defer rows.Close()

	targets := []target{}
	for rows.Next() {
		var t target
		if err := rows.Scan(&t.WorkspaceID, &t.OwnerID); err != nil {
			return nil, fmt.Errorf("read workspace to backfill: %w", err)
		}
		targets = append(targets, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read workspaces to backfill: %w", err)
	}
	return targets, nil
}

// seedTargets migrates every owned target, stopping at the first failure so an
// operator sees the workspace that broke.
func seedTargets(ctx context.Context, targets []target, seed func(context.Context, target) error) (BackfillResult, error) {
	var result BackfillResult
	for _, t := range targets {
		result.Workspaces++
		if !t.OwnerID.Valid {
			result.Skipped++
			continue
		}
		if err := seed(ctx, t); err != nil {
			return result, fmt.Errorf("migrate workspace %s: %w", uuid.UUID(t.WorkspaceID.Bytes), err)
		}
		result.Seeded++
	}
	return result, nil
}

func seedWorkspace(ctx context.Context, pool *pgxpool.Pool, t target) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	if _, err := migrateWorkspace(ctx, db.New(tx), t); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}
	return nil
}

// migrateWorkspace seeds the unified pipeline (which leaves existing objects
// alone), then moves issues off the two legacy pipelines onto its project.
// Statuses and parent links are carried over by the plan; only status and
// project are written, so no issue tree relationship can be lost.
func migrateWorkspace(ctx context.Context, q backfillStore, t target) (int, error) {
	if err := Upgrade(ctx, q, t.WorkspaceID, t.OwnerID); err != nil {
		return 0, err
	}

	workflows, err := q.ListIssueWorkflows(ctx, t.WorkspaceID)
	if err != nil {
		return 0, fmt.Errorf("list issue workflows: %w", err)
	}
	var unifiedWorkflowID pgtype.UUID
	legacyWorkflowIDs := map[pgtype.UUID]bool{}
	for _, workflow := range workflows {
		switch {
		case samePipelineName(workflow.Name, WorkflowName):
			unifiedWorkflowID = workflow.ID
		case samePipelineName(workflow.Name, legacyStationWorkflowName),
			samePipelineName(workflow.Name, legacyDevWorkflowName):
			legacyWorkflowIDs[workflow.ID] = true
		}
	}
	if !unifiedWorkflowID.Valid {
		return 0, fmt.Errorf("workspace %s has no unified workflow after seeding", uuidText(t.WorkspaceID))
	}

	projects, err := q.ListProjects(ctx, db.ListProjectsParams{
		WorkspaceID:     t.WorkspaceID,
		IncludeArchived: true,
	})
	if err != nil {
		return 0, fmt.Errorf("list projects: %w", err)
	}
	// Prefer the project bound to the unified workflow; fall back to the title
	// only when a workspace re-pointed or renamed that binding.
	var unifiedProjectID pgtype.UUID
	for _, project := range projects {
		if project.WorkflowID == unifiedWorkflowID {
			unifiedProjectID = project.ID
			break
		}
	}
	if !unifiedProjectID.Valid {
		for _, project := range projects {
			if samePipelineName(project.Title, ProjectTitle) {
				unifiedProjectID = project.ID
				break
			}
		}
	}
	if !unifiedProjectID.Valid {
		return 0, fmt.Errorf("workspace %s has no unified project after seeding", uuidText(t.WorkspaceID))
	}

	legacyProjectIDs := []pgtype.UUID{}
	seenLegacy := map[pgtype.UUID]bool{}
	for _, project := range projects {
		isLegacy := legacyWorkflowIDs[project.WorkflowID] ||
			samePipelineName(project.Title, legacyStationProjectTitle) ||
			samePipelineName(project.Title, legacyDevProjectTitle)
		if isLegacy && !seenLegacy[project.ID] {
			seenLegacy[project.ID] = true
			legacyProjectIDs = append(legacyProjectIDs, project.ID)
		}
	}

	// Read every legacy issue before writing any: a project rebind during the
	// write phase must not shift a later page's offset.
	var issues []migrationIssue
	for _, projectID := range legacyProjectIDs {
		for offset := int32(0); ; {
			rows, err := q.ListIssues(ctx, db.ListIssuesParams{
				WorkspaceID: t.WorkspaceID,
				ProjectID:   projectID,
				Limit:       issuePageSize,
				Offset:      offset,
			})
			if err != nil {
				return 0, fmt.Errorf("list issues in project %s: %w", uuidText(projectID), err)
			}
			for _, row := range rows {
				issues = append(issues, migrationIssue{
					ID:            row.ID,
					Status:        row.Status,
					ProjectID:     row.ProjectID,
					ParentIssueID: row.ParentIssueID,
				})
			}
			if len(rows) < issuePageSize {
				break
			}
			offset += issuePageSize
		}
	}

	updates := planMigration(issues, unifiedProjectID)
	for _, update := range updates {
		if _, err := q.UpdateIssue(ctx, db.UpdateIssueParams{
			ID:        update.ID,
			Status:    update.Status,
			ProjectID: update.ProjectID,
		}); err != nil {
			return 0, fmt.Errorf("move issue %s: %w", uuidText(update.ID), err)
		}
	}
	if err := upgradeUnifiedIssueStatuses(ctx, q, t.WorkspaceID, unifiedProjectID); err != nil {
		return 0, err
	}
	return len(updates), nil
}

// upgradeUnifiedIssueStatuses rewrites issues already in the unified project
// from previous pipeline keys onto the current eight-stage keys. It runs after
// the legacy project moves and is a no-op once every issue is on a stage key.
func upgradeUnifiedIssueStatuses(
	ctx context.Context,
	q backfillStore,
	workspaceID, unifiedProjectID pgtype.UUID,
) error {
	var issues []migrationIssue
	for offset := int32(0); ; {
		rows, err := q.ListIssues(ctx, db.ListIssuesParams{
			WorkspaceID: workspaceID,
			ProjectID:   unifiedProjectID,
			Limit:       issuePageSize,
			Offset:      offset,
		})
		if err != nil {
			return fmt.Errorf("list unified issues: %w", err)
		}
		for _, row := range rows {
			issues = append(issues, migrationIssue{
				ID:            row.ID,
				Status:        row.Status,
				ProjectID:     row.ProjectID,
				ParentIssueID: row.ParentIssueID,
			})
		}
		if len(rows) < issuePageSize {
			break
		}
		offset += issuePageSize
	}
	for _, update := range planStatusUpgrade(issues) {
		if _, err := q.UpdateIssue(ctx, db.UpdateIssueParams{
			ID:     update.ID,
			Status: update.Status,
		}); err != nil {
			return fmt.Errorf("upgrade issue status %s: %w", uuidText(update.ID), err)
		}
	}
	return nil
}

// samePipelineName compares names the way the seeding engine does, so a
// workspace that capitalised a pipeline name is still recognised.
func samePipelineName(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
}
