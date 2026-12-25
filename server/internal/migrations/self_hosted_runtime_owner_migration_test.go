package migrations

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Rolling back the self-hosted owner migration hands each adopted runtime
// back to the account whose credential runs it before the column that names
// that account is dropped. Rows the service account registered itself stay
// with it.
func TestSelfHostedRuntimeOwnerDownRestoresCredentialOwner(t *testing.T) {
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

	schema := "self_hosted_owner_down_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quotedSchema := pgx.Identifier{schema}.Sanitize()
	if _, err := pool.Exec(ctx, "CREATE SCHEMA "+quotedSchema); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DROP SCHEMA "+quotedSchema+" CASCADE")
	})
	conn, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatalf("acquire connection: %v", err)
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, `SELECT set_config('search_path', $1, false)`, schema); err != nil {
		t.Fatalf("set search path: %v", err)
	}

	const (
		adopted   = "11111111-1111-4111-8111-111111111111"
		svcOwned  = "22222222-2222-4222-8222-222222222222"
		service   = "33333333-3333-4333-8333-333333333333"
		member    = "44444444-4444-4444-8444-444444444444"
		untouched = "55555555-5555-4555-8555-555555555555"
	)
	if _, err := conn.Exec(ctx, `
		CREATE TABLE agent_runtime (
			id UUID PRIMARY KEY,
			owner_id UUID,
			visibility TEXT NOT NULL DEFAULT 'private',
			shared_with UUID[] NOT NULL DEFAULT '{}',
			updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
		);
		ALTER TABLE agent_runtime ADD COLUMN transport_owner_id UUID;
	`); err != nil {
		t.Fatalf("create fixture: %v", err)
	}
	applyMigrationFile(t, ctx, conn.Conn(), "90938_self_hosted_runtime_prior_access.up.sql")
	if _, err := conn.Exec(ctx, `
		INSERT INTO agent_runtime (id, owner_id, transport_owner_id, prior_visibility) VALUES
			($1, $3, $4, 'private'),
			($2, $3, NULL, NULL),
			($5, $4, NULL, NULL);
	`, adopted, svcOwned, service, member, untouched); err != nil {
		t.Fatalf("insert fixture: %v", err)
	}

	applyMigrationFile(t, ctx, conn.Conn(), "90938_self_hosted_runtime_prior_access.down.sql")
	applyMigrationFile(t, ctx, conn.Conn(), "90937_self_hosted_runtime_service_owner.down.sql")

	owners := map[string]string{}
	rows, err := conn.Query(ctx, `SELECT id::text, owner_id::text FROM agent_runtime`)
	if err != nil {
		t.Fatalf("read runtimes: %v", err)
	}
	for rows.Next() {
		var id, owner string
		if err := rows.Scan(&id, &owner); err != nil {
			t.Fatalf("scan: %v", err)
		}
		owners[id] = owner
	}
	rows.Close()
	want := map[string]string{adopted: member, svcOwned: service, untouched: member}
	for id, owner := range want {
		if owners[id] != owner {
			t.Errorf("runtime %s owner %s, want %s", id, owners[id], owner)
		}
	}
	var leftover int
	if err := conn.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns
		WHERE table_schema = $1 AND table_name = 'agent_runtime'
		  AND column_name IN ('transport_owner_id', 'prior_visibility', 'prior_shared_with')`, schema).Scan(&leftover); err != nil {
		t.Fatalf("read columns: %v", err)
	}
	if leftover != 0 {
		t.Fatalf("%d self-hosted columns left after rollback", leftover)
	}
}
