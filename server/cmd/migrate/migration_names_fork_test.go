package main

import (
	"context"
	"fmt"
	"maps"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/migrations"
)

func TestRenamedMigrationsMatchTheFiles(t *testing.T) {
	t.Parallel()
	onDisk := make(map[string]bool)
	for _, direction := range []string{"up", "down"} {
		files, err := filepath.Glob(filepath.Join("..", "..", "migrations", "*."+direction+".sql"))
		if err != nil || len(files) == 0 {
			t.Fatalf("list %s migrations: %v", direction, err)
		}
		for _, file := range files {
			onDisk[migrations.ExtractVersion(file)] = true
		}
	}
	if len(formerNames) != len(renamedMigrations) {
		t.Errorf("%d renamed migrations share %d current names", len(renamedMigrations), len(formerNames))
	}
	for old, current := range renamedMigrations {
		if !onDisk[current] {
			t.Errorf("%s: its current name %s has no file", old, current)
		}
		if onDisk[old] {
			t.Errorf("%s still has a file", old)
		}
		if _, both := formerNames[old]; both {
			t.Errorf("%s is listed both as an old and as a current name", old)
		}
	}
	// The five-digit block holds what was deployed under a shorter number and
	// nothing else.
	for version := range onDisk {
		number, _, _ := strings.Cut(version, "_")
		if _, renamed := formerNames[version]; len(number) == 5 && !renamed {
			t.Errorf("%s: the 90000 block is closed; create migrations with scripts/vertex/new-migration.mjs", version)
		}
	}
}

// renamedFixture is a private schema with its own bookkeeping table and three
// migrations: two that were renamed and one that was not. Their SQL fails when
// it runs a second time. The tests that use it stay serial: the package's
// query-plan tests run in parallel and need VACUUM to mark their tables
// all-visible, which any other open snapshot in the database prevents.
type renamedFixture struct {
	pool     *pgxpool.Pool
	schema   string
	options  runOptions
	versions []string // current names, in apply order
	former   []string // old name of versions[0] and versions[1]
}

func newRenamedFixture(t *testing.T) *renamedFixture {
	t.Helper()
	admin := openTestPool(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	schema := createScratchSchema(t, ctx, admin, "renamed_migrations_")
	pool := openTestPoolWithSearchPath(t, schema)
	if _, err := pool.Exec(ctx, `CREATE TABLE schema_migrations (
		version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
	)`); err != nil {
		t.Fatal(err)
	}
	old := slices.Sorted(maps.Keys(renamedMigrations))[:2]
	f := &renamedFixture{
		pool: pool, schema: schema, former: old,
		versions: []string{renamedMigrations[old[0]], renamedMigrations[old[1]], "20270102030405_never_renamed"},
		options: runOptions{
			SchemaMigrationsTable: schema + ".schema_migrations",
			AdvisoryLockKey:       int64(rand.Uint64()&0x7fffffffffffffff) | 1,
		},
	}
	return f
}

func (f *renamedFixture) table(i int) string { return fmt.Sprintf("applied_%d", i) }

func (f *renamedFixture) run(t *testing.T, direction string) {
	t.Helper()
	dir := t.TempDir()
	options := f.options
	options.Direction = direction
	for i, version := range f.versions {
		sql := "CREATE TABLE " + f.table(i) + " (id INT);"
		if direction == "down" {
			sql = "DROP TABLE " + f.table(i) + ";"
		}
		path := filepath.Join(dir, version+"."+direction+".sql")
		if err := os.WriteFile(path, []byte(sql), 0o600); err != nil {
			t.Fatal(err)
		}
		options.Files = append(options.Files, path)
	}
	migrations.SortFiles(options.Files, direction)
	if err := runMigrations(t.Context(), f.pool, options); err != nil {
		t.Fatalf("migrate %s: %v", direction, err)
	}
}

func (f *renamedFixture) record(t *testing.T, at time.Time, versions ...string) {
	t.Helper()
	for _, version := range versions {
		if _, err := f.pool.Exec(t.Context(), "INSERT INTO schema_migrations VALUES ($1, $2)", version, at); err != nil {
			t.Fatal(err)
		}
	}
}

func (f *renamedFixture) recorded(t *testing.T) map[string]time.Time {
	t.Helper()
	rows, err := f.pool.Query(t.Context(), "SELECT version, applied_at FROM schema_migrations")
	if err != nil {
		t.Fatal(err)
	}
	got := make(map[string]time.Time)
	var version string
	var at time.Time
	if _, err := pgx.ForEachRow(rows, []any{&version, &at}, func() error {
		got[version] = at.UTC()
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return got
}

// ran reports which of the fixture's migrations executed their SQL.
func (f *renamedFixture) ran(t *testing.T) []bool {
	t.Helper()
	ran := make([]bool, len(f.versions))
	for i := range f.versions {
		if err := f.pool.QueryRow(t.Context(), "SELECT to_regclass($1) IS NOT NULL", f.schema+"."+f.table(i)).Scan(&ran[i]); err != nil {
			t.Fatal(err)
		}
	}
	return ran
}

func (f *renamedFixture) assertNames(t *testing.T, want ...string) {
	t.Helper()
	got := slices.Sorted(maps.Keys(f.recorded(t)))
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("recorded names = %v, want %v", got, want)
	}
}

func TestRenamedMigrationsAreNotAppliedAgain(t *testing.T) {
	for name, recorded := range map[string]func(f *renamedFixture) []string{
		"only old names":     func(f *renamedFixture) []string { return f.former },
		"only current names": func(f *renamedFixture) []string { return f.versions[:2] },
		"one of each":        func(f *renamedFixture) []string { return []string{f.former[0], f.versions[1]} },
		"one with both":      func(f *renamedFixture) []string { return []string{f.former[0], f.versions[0], f.former[1]} },
	} {
		t.Run(name, func(t *testing.T) {
			f := newRenamedFixture(t)
			at := time.Date(2026, 3, 4, 5, 6, 7, 0, time.UTC)
			f.record(t, at, recorded(f)...)
			f.record(t, at, f.versions[2])

			f.run(t, "up")
			if ran := f.ran(t); slices.Contains(ran, true) {
				t.Errorf("migrations executed = %v, want none", ran)
			}
			f.assertNames(t, append(slices.Clone(f.versions), f.former...)...)
			first := f.recorded(t)
			for version, applied := range first {
				if !applied.Equal(at) {
					t.Errorf("%s applied_at = %v, want the original %v", version, applied, at)
				}
			}

			f.run(t, "up")
			if second := f.recorded(t); !maps.Equal(first, second) {
				t.Errorf("a second run changed the records: %v, then %v", first, second)
			}
		})
	}
}

func TestRenamedMigrationIsRecordedAndForgottenUnderAllNames(t *testing.T) {
	f := newRenamedFixture(t)
	f.record(t, time.Now(), f.former[0]) // applied by an older build

	f.run(t, "up")
	if ran, want := f.ran(t), []bool{false, true, true}; !slices.Equal(ran, want) {
		t.Fatalf("migrations executed = %v, want %v", ran, want)
	}
	f.assertNames(t, append(slices.Clone(f.versions), f.former...)...)

	if _, err := f.pool.Exec(t.Context(), "CREATE TABLE "+f.table(0)+" (id INT)"); err != nil {
		t.Fatal(err)
	}
	f.run(t, "down")
	if ran := f.ran(t); slices.Contains(ran, true) {
		t.Errorf("tables left after rollback = %v, want none", ran)
	}
	f.assertNames(t)
}

// A database an older build migrated can be rolled back directly, without an up
// run of this build in between.
func TestRollbackFindsAMigrationRecordedUnderItsOldName(t *testing.T) {
	f := newRenamedFixture(t)
	f.record(t, time.Now(), f.former[0])
	if _, err := f.pool.Exec(t.Context(), "CREATE TABLE "+f.table(0)+" (id INT)"); err != nil {
		t.Fatal(err)
	}
	f.run(t, "down")
	if f.ran(t)[0] {
		t.Error("the migration was not rolled back")
	}
	f.assertNames(t)
}
