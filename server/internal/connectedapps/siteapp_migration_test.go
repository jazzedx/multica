package connectedapps

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/multica-ai/multica/server/internal/migrations"
)

// testDBPool connects to the test database, or skips when there is none.
func testDBPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		t.Skip("DATABASE_URL not set; skipping live-Postgres test")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := pool.Ping(context.Background()); err != nil {
		t.Skipf("database unreachable: %v", err)
	}
	return pool
}

func readMigration(t *testing.T, name string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "migrations", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func offeredSiteAppSlugs() []string {
	var slugs []string
	for _, spec := range siteApps {
		slugs = append(slugs, spec.Slug)
	}
	sort.Strings(slugs)
	return slugs
}

// The CHECK is replaced as a whole by each migration that adds a site app, so
// two branches adding one each silently drop the other's. The last list must
// name exactly the apps the code offers.
func TestLatestSiteAppSlugCheckMatchesOfferedApps(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("..", "..", "migrations", "*.up.sql"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no migrations found: %v", err)
	}
	migrations.SortFiles(files, "up")
	list := regexp.MustCompile(`(?s)ADD CONSTRAINT site_app_connection_app_slug_check\s+CHECK \(app_slug IN \(([^)]*)\)\)`)
	latest, from := "", ""
	for _, file := range files {
		if m := list.FindStringSubmatch(readMigration(t, filepath.Base(file))); m != nil {
			latest, from = m[1], filepath.Base(file)
		}
	}
	var got []string
	for _, slug := range strings.Split(latest, ",") {
		got = append(got, strings.Trim(strings.TrimSpace(slug), "'"))
	}
	sort.Strings(got)
	if want := offeredSiteAppSlugs(); !slices.Equal(got, want) {
		t.Errorf("%s allows %v, the code offers %v", from, got, want)
	}
}

func TestSiteAppConnectionAcceptsEveryOfferedSlug(t *testing.T) {
	ctx := context.Background()
	tx, err := testDBPool(t).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	for _, slug := range offeredSiteAppSlugs() {
		if _, err := tx.Exec(ctx, `
			INSERT INTO site_app_connection (app_slug, owner_id, workspace_id, connected_by, site_url, username)
			VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'https://example.test', 'u')`, slug); err != nil {
			t.Fatalf("insert %s: %v", slug, err)
		}
	}
}

// A database that stored DevOps or RBT accounts after 90953 must get through 90954
// and 20261222145736, and back down, without losing them. The migrations run against a
// temporary table that shadows the shared one.
func TestSiteAppSlugMigrationsKeepExistingAccounts(t *testing.T) {
	ctx := context.Background()
	tx, err := testDBPool(t).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	exec := func(what, sql string) {
		t.Helper()
		if _, err := tx.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", what, err)
		}
	}
	run := func(name string) {
		t.Helper()
		exec(name, readMigration(t, name))
	}
	exec("temp table", `CREATE TEMP TABLE site_app_connection (app_slug TEXT NOT NULL) ON COMMIT DROP`)
	run("90953_site_app_connection_devops_rbt.up.sql")
	exec("seed", `INSERT INTO site_app_connection VALUES ('devops'), ('rbt')`)
	run("90954_site_app_connection_nexus.up.sql")
	exec("nexus", `INSERT INTO site_app_connection VALUES ('nexus')`)
	run("20261222145736_site_app_connection_slug_check_repair.up.sql")
	run("20261222145736_site_app_connection_slug_check_repair.up.sql")
	run("20261222145736_site_app_connection_slug_check_repair.down.sql")
	run("90954_site_app_connection_nexus.down.sql")
	var left int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM site_app_connection`).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 2 {
		t.Errorf("rows after rolling 90954 back = %d, want the devops and rbt rows", left)
	}
}
