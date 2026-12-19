package linearflow

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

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

// Backfill seeds the linear pipeline into every existing workspace. Each
// workspace is handled in its own transaction, so one failure leaves the
// workspaces before it committed and names the one that broke. Ensure leaves
// what a workspace already has untouched, so a second pass writes nothing.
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

func seedWorkspace(ctx context.Context, pool *pgxpool.Pool, t target) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	if err := Ensure(ctx, db.New(tx), t.WorkspaceID, t.OwnerID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}
	return nil
}
