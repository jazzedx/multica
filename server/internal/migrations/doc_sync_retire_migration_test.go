package migrations

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

const docSyncRetireTestSchema = "doc_sync_retire_test"

// TestDocSyncRetireClearsStoredTokens checks that retiring external doc sync
// wipes the sealed tokens every leftover source still holds and disables it,
// and that running the migration again is harmless.
func TestDocSyncRetireClearsStoredTokens(t *testing.T) {
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		t.Skip("integration test requires Postgres at DATABASE_URL")
	}

	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatalf("connect to Postgres: %v", err)
	}
	defer pool.Close()

	conn, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatalf("acquire Postgres connection: %v", err)
	}
	defer conn.Release()

	cleanup := func() {
		_, _ = pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+docSyncRetireTestSchema+" CASCADE")
	}
	cleanup()
	t.Cleanup(cleanup)
	if _, err := conn.Exec(ctx, "CREATE SCHEMA "+docSyncRetireTestSchema); err != nil {
		t.Fatalf("create isolated migration schema: %v", err)
	}
	if _, err := conn.Exec(ctx, `SELECT set_config('search_path', $1, false)`, docSyncRetireTestSchema); err != nil {
		t.Fatalf("set isolated migration search path: %v", err)
	}

	for _, name := range []string{
		"90785_doc_sync.up.sql",
		"90789_doc_sync_selection.up.sql",
		"90791_doc_sync_source_pat.up.sql",
		"90792_doc_sync_connection.up.sql",
	} {
		applyMigrationFile(t, ctx, conn.Conn(), name)
	}

	if _, err := conn.Exec(ctx, `
		INSERT INTO doc_sync_source (workspace_id, name, provider, created_by_type, created_by_id, pat_sealed, pat_team, base_url)
		VALUES (gen_random_uuid(), 'ONES', 'ones', 'member', gen_random_uuid(), 'sealed-token', 'team-1', 'https://wiki.example.com'),
		       (gen_random_uuid(), 'Plain', 'confluence', 'member', gen_random_uuid(), '', '', '')
	`); err != nil {
		t.Fatalf("insert sync sources: %v", err)
	}

	for i := 0; i < 2; i++ {
		applyMigrationFile(t, ctx, conn.Conn(), "90933_doc_sync_retire.up.sql")
	}

	var remaining, total int
	if err := conn.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE pat_sealed <> '' OR pat_team <> '' OR enabled), count(*)
		  FROM doc_sync_source
	`).Scan(&remaining, &total); err != nil {
		t.Fatalf("read sync sources: %v", err)
	}
	if total != 2 {
		t.Fatalf("expected the sources themselves to stay, got %d", total)
	}
	if remaining != 0 {
		t.Fatalf("expected every token cleared and source disabled, %d still hold one or are enabled", remaining)
	}
}
