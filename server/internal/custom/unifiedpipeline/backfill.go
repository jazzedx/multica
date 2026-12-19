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

// issuePageSize bounds one ListIssues read.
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

// backfillStore is the seed store plus the one read and one write the status
// migration needs. Both db.Queries and the in-memory test store satisfy it.
type backfillStore interface {
	Store
	UpdateIssueWorkflow(ctx context.Context, arg db.UpdateIssueWorkflowParams) (db.IssueWorkflow, error)
	ListIssues(ctx context.Context, arg db.ListIssuesParams) ([]db.ListIssuesRow, error)
	UpdateIssue(ctx context.Context, arg db.UpdateIssueParams) (db.Issue, error)
}

// Backfill migrates every existing workspace onto the current unified
// pipeline. Each workspace is handled in its own transaction, so one failure
// leaves the workspaces before it committed. A second pass writes nothing:
// re-keyed issues already carry the current status keys.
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

	if err := migrateWorkspace(ctx, db.New(tx), t); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}
	return nil
}

// migrateWorkspace seeds the unified pipeline (which leaves existing objects
// alone), then re-keys issues already in its project from previous column keys
// onto the current eight-stage keys. Only status is written, so no issue tree
// relationship can be lost.
func migrateWorkspace(ctx context.Context, q backfillStore, t target) error {
	if err := Upgrade(ctx, q, t.WorkspaceID, t.OwnerID); err != nil {
		return err
	}

	workflows, err := q.ListIssueWorkflows(ctx, t.WorkspaceID)
	if err != nil {
		return fmt.Errorf("list issue workflows: %w", err)
	}
	var unifiedWorkflowID pgtype.UUID
	for _, workflow := range workflows {
		if samePipelineName(workflow.Name, WorkflowName) {
			unifiedWorkflowID = workflow.ID
			break
		}
	}
	if !unifiedWorkflowID.Valid {
		return fmt.Errorf("workspace %s has no unified workflow after seeding", uuidText(t.WorkspaceID))
	}

	projects, err := q.ListProjects(ctx, db.ListProjectsParams{
		WorkspaceID:     t.WorkspaceID,
		IncludeArchived: true,
	})
	if err != nil {
		return fmt.Errorf("list projects: %w", err)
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
		return fmt.Errorf("workspace %s has no unified project after seeding", uuidText(t.WorkspaceID))
	}
	return upgradeUnifiedIssueStatuses(ctx, q, t.WorkspaceID, unifiedProjectID)
}

// upgradeUnifiedIssueStatuses rewrites issues already in the unified project
// from previous pipeline keys onto the current eight-stage keys. It is a no-op
// once every issue is on a stage key.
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
