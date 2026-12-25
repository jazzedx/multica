package linearflow

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// restoreArchivedStatusSQL reactivates an archived status row under its key.
// The generated query set has no unarchive statement, so the backfill store
// runs this one directly inside the workspace transaction.
const restoreArchivedStatusSQL = `
UPDATE issue_status SET
    name = $1,
    description = $2,
    category = $3,
    color = $4,
    archived_at = NULL,
    updated_at = now()
WHERE id = $5::uuid
  AND workspace_id = $6::uuid
  AND archived_at IS NOT NULL`

// backfillStore adds archived-status restore to the generated query set.
type backfillStore struct {
	*db.Queries
	tx pgx.Tx
}

// RestoreIssueStatusEntry reactivates an archived status row.
func (s backfillStore) RestoreIssueStatusEntry(ctx context.Context, arg pipeline.RestoreIssueStatusParams) error {
	tag, err := s.tx.Exec(ctx, restoreArchivedStatusSQL,
		arg.Name, arg.Description, arg.Category, arg.Color, arg.ID, arg.WorkspaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("archived status %s was not restored", pipeline.UUIDText(arg.ID))
	}
	return nil
}

// BackfillResult counts what one backfill pass did.
type BackfillResult struct {
	// Workspaces is every workspace the pass looked at.
	Workspaces int
	// Seeded is how many workspaces were seeded successfully.
	Seeded int
	// Skipped is how many had no owner member to attribute the seed to.
	Skipped int
}

// target is one workspace to backfill and the member its 审核 stage belongs to.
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

// Backfill seeds or upgrades the linear pipeline in every existing workspace.
// Each workspace is handled in its own transaction, so one failure leaves the
// workspaces before it committed and names the one that broke. A workspace
// that already has the current pipeline is left untouched, so a second pass
// writes nothing.
func Backfill(ctx context.Context, pool *pgxpool.Pool) (BackfillResult, error) {
	cfg, err := FromEnv()
	if err != nil {
		return BackfillResult{}, err
	}
	targets, err := listTargets(ctx, pool)
	if err != nil {
		return BackfillResult{}, err
	}
	return seedTargets(ctx, targets, func(ctx context.Context, t target) error {
		return seedWorkspace(ctx, pool, t, cfg)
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

// seedTargets seeds every owned target, stopping at the first failure so an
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
			return result, fmt.Errorf("seed workspace %s: %w", uuid.UUID(t.WorkspaceID.Bytes), err)
		}
		result.Seeded++
	}
	return result, nil
}

func seedWorkspace(ctx context.Context, pool *pgxpool.Pool, t target, cfg Config) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	if err := upgradeWithConfig(ctx, backfillStore{Queries: db.New(tx), tx: tx}, t.WorkspaceID, t.OwnerID, cfg); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}
	return nil
}
