package requirementmgmt

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/jackc/pgx/v5/pgxpool"
)

// defaultDatabaseURL is the local development database the backfill command
// falls back to when DATABASE_URL is not set.
const defaultDatabaseURL = "postgres://multica:multica@localhost:5432/multica?sslmode=disable"

// databaseURL is the connection string the backfill command connects with.
func databaseURL() string {
	if url := os.Getenv("DATABASE_URL"); url != "" {
		return url
	}
	return defaultDatabaseURL
}

// RunBackfillCommand seeds the requirement-management defaults into every
// workspace that already exists, and is the body of
// cmd/backfill_requirement_mgmt. It runs until the first failure so an
// operator sees the workspace that broke.
func RunBackfillCommand() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := pgxpool.New(ctx, databaseURL())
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
	slog.Info("requirement management backfill complete",
		"workspaces", result.Workspaces, "seeded", result.Seeded, "skipped", result.Skipped)
	return nil
}
