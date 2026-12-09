// backfill_requirement_mgmt seeds the requirement-management defaults into
// every workspace that already exists. New workspaces get them at creation
// time; this command covers the ones created before that, and can be re-run
// safely because seeding only fills what a workspace is still missing.
//
// Each workspace is seeded in its own transaction, so a failure leaves the
// workspaces before it committed and names the one that broke.
package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/logger"
)

func main() {
	logger.Init()
	if err := run(); err != nil {
		slog.Error("requirement management backfill failed", "error", err)
		os.Exit(1)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		dbURL = "postgres://multica:multica@localhost:5432/multica?sslmode=disable"
	}
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		return fmt.Errorf("connect to database: %w", err)
	}
	defer pool.Close()
	if err := pool.Ping(ctx); err != nil {
		return fmt.Errorf("ping database: %w", err)
	}

	result, err := requirementmgmt.Backfill(ctx, pool)
	if err != nil {
		return err
	}
	slog.Info("requirement management backfill complete",
		"workspaces", result.Workspaces, "seeded", result.Seeded, "skipped", result.Skipped)
	return nil
}
