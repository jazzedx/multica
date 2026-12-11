package stationflow

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// defaultDatabaseURL is the local development database the backfill command
// falls back to when DATABASE_URL is not set.
const defaultDatabaseURL = "postgres://multica:multica@localhost:5432/multica?sslmode=disable"

// BackfillResult counts what one backfill pass did.
type BackfillResult struct {
	// Workspaces is every workspace the pass looked at.
	Workspaces int
	// Seeded is how many of them were seeded.
	Seeded int
	// Skipped is how many had no owner member to hand the gates to.
	Skipped int
}

// target is one workspace to seed and the member its gates belong to. OwnerID
// is invalid when the workspace has no owner.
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

// Backfill seeds the nine-station pipeline into every existing workspace. Each
// workspace is seeded in its own transaction, so one failure leaves the
// workspaces before it committed, and seeding is idempotent: a second pass only
// fills what is still missing.
func Backfill(ctx context.Context, pool *pgxpool.Pool) (BackfillResult, error) {
	targets, err := listTargets(ctx, pool)
	if err != nil {
		return BackfillResult{}, err
	}
	var result BackfillResult
	for _, t := range targets {
		result.Workspaces++
		if !t.OwnerID.Valid {
			result.Skipped++
			continue
		}
		if err := seedWorkspace(ctx, pool, t); err != nil {
			return result, fmt.Errorf("seed workspace %s: %w", uuid.UUID(t.WorkspaceID.Bytes), err)
		}
		result.Seeded++
	}
	return result, nil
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

// RunBackfillCommand seeds the pipeline into every workspace that already
// exists, and is the body of cmd/backfill_station_flow. It runs until the first
// failure so an operator sees the workspace that broke.
func RunBackfillCommand() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	url := os.Getenv("DATABASE_URL")
	if url == "" {
		url = defaultDatabaseURL
	}
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return fmt.Errorf("connect to database: %w", err)
	}
	defer pool.Close()
	if err := pool.Ping(ctx); err != nil {
		return fmt.Errorf("ping database: %w", err)
	}

	result, err := Backfill(ctx, pool)
	if err != nil {
		return err
	}
	slog.Info("nine-station pipeline backfill complete",
		"workspaces", result.Workspaces, "seeded", result.Seeded, "skipped", result.Skipped)
	return nil
}
