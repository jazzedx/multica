package testutil

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestIsolatedDatabaseDSN(t *testing.T) {
	for _, dsn := range []string{
		"postgres://tester:p%40ss@localhost:5432/original?sslmode=disable",
		"postgresql://tester:p%40ss@localhost:5432/original?database=override&dbname=other&sslmode=disable",
		"host=localhost port=5432 user=tester password='p@ss' dbname=original sslmode=disable",
		"host=localhost port=5432 user=tester password='p@ss' database=original dbname=override sslmode=disable",
	} {
		target, err := isolatedDatabaseDSN(dsn, "multica_test_target")
		if err != nil {
			t.Fatal(err)
		}
		config, err := pgx.ParseConfig(target)
		if err != nil {
			t.Fatal(err)
		}
		if config.Database != "multica_test_target" || config.User != "tester" || config.Password != "p@ss" || config.TLSConfig != nil {
			t.Fatal("database override did not preserve the other connection settings")
		}
	}
}

func TestIsolatedDBCleanup(t *testing.T) {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		t.Skip("explicit disposable DATABASE_URL required")
	}
	var name string
	t.Run("migrated database", func(t *testing.T) {
		pool := IsolatedDB(t, dsn)
		var migrated bool
		if err := pool.QueryRow(context.Background(), `SELECT current_database(),
			to_regclass('public.channel_installation') IS NOT NULL AND
			to_regclass('public.channel_chat_session_binding') IS NOT NULL`).Scan(&name, &migrated); err != nil {
			t.Fatal(err)
		}
		if !migrated {
			t.Fatal("isolated database is missing migrated channel tables")
		}
		if os.Getenv("DATABASE_URL") != dsn {
			t.Fatal("isolated database changed process DATABASE_URL")
		}
	})
	if name == "" {
		t.Fatal("isolated database was not created")
	}
	admin, err := pgx.Connect(context.Background(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(context.Background())
	var exists bool
	if err := admin.QueryRow(context.Background(), "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname=$1)", name).Scan(&exists); err != nil {
		t.Fatal(err)
	}
	if exists {
		t.Fatal("isolated database survived test cleanup")
	}
}

func TestStaleIsolatedDB(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	hex := "0123456789abcdef0123456789abcdef"
	for _, tc := range []struct {
		name  string
		stale bool
	}{
		{fmt.Sprintf("multica_test_%d_%s", now.Add(-7*time.Hour).Unix(), hex), true},
		{fmt.Sprintf("multica_test_%d_%s", now.Add(-time.Hour).Unix(), hex), false},
		{fmt.Sprintf("multica_test_%d_%s", now.Add(time.Hour).Unix(), hex), false},
		// Names from before timestamps were recorded have no known age.
		{"multica_test_" + hex, false},
		{fmt.Sprintf("multica_test_%d_%s_extra", now.Add(-7*time.Hour).Unix(), hex), false},
		{fmt.Sprintf("multica_%d_%s", now.Add(-7*time.Hour).Unix(), hex), false},
		{"multica", false},
	} {
		if got := staleIsolatedDB(tc.name, now); got != tc.stale {
			t.Errorf("staleIsolatedDB(%q) = %v, want %v", tc.name, got, tc.stale)
		}
	}
}

func TestSweepStaleIsolatedDBs(t *testing.T) {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		t.Skip("explicit disposable DATABASE_URL required")
	}
	ctx := context.Background()
	admin, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	now := time.Now()
	suffix := fmt.Sprintf("%032x", now.UnixNano())
	stale := fmt.Sprintf("multica_test_%d_%s", now.Add(-7*time.Hour).Unix(), suffix)
	fresh := fmt.Sprintf("multica_test_%d_%s", now.Unix(), suffix)
	for _, name := range []string{stale, fresh} {
		ident := pgx.Identifier{name}.Sanitize()
		if _, err := admin.Exec(ctx, "CREATE DATABASE "+ident+" TEMPLATE template0"); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_, _ = admin.Exec(context.Background(), "DROP DATABASE IF EXISTS "+ident+" WITH (FORCE)")
		})
	}
	sweepStaleIsolatedDBs(ctx, admin, now)
	for name, want := range map[string]bool{stale: false, fresh: true} {
		var exists bool
		if err := admin.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname=$1)", name).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if exists != want {
			t.Errorf("database %s exists = %v, want %v", name, exists, want)
		}
	}
}
