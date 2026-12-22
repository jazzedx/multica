package migrations

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Servers that exist before the access columns keep admitting every agent;
// servers created afterwards admit none until an administrator selects some.
func TestWorkspaceServerAgentAccessMigration(t *testing.T) {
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

	if _, err := conn.Exec(ctx, `CREATE TEMP TABLE workspace_server (id uuid PRIMARY KEY)`); err != nil {
		t.Fatalf("create temporary server table: %v", err)
	}
	const existing = "00000000-0000-0000-0000-000000000901"
	const created = "00000000-0000-0000-0000-000000000902"
	if _, err := conn.Exec(ctx, `INSERT INTO workspace_server (id) VALUES ($1)`, existing); err != nil {
		t.Fatal(err)
	}
	applyMigrationFile(t, ctx, conn.Conn(), "90939_workspace_server_agent_access.up.sql")
	if _, err := conn.Exec(ctx, `INSERT INTO workspace_server (id) VALUES ($1)`, created); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]string{existing: "all", created: "selected"} {
		var access string
		var allowed int
		if err := conn.QueryRow(ctx, `SELECT agent_access, cardinality(allowed_agent_ids) FROM workspace_server WHERE id=$1`, id).Scan(&access, &allowed); err != nil {
			t.Fatal(err)
		}
		if access != want || allowed != 0 {
			t.Fatalf("server %s: access %q with %d agents, want %q with none", id, access, allowed, want)
		}
	}
	applyMigrationFile(t, ctx, conn.Conn(), "90939_workspace_server_agent_access.down.sql")
	applyMigrationFile(t, ctx, conn.Conn(), "90939_workspace_server_agent_access.up.sql")
}
