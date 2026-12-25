package testutil

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// isolatedDBTimeout only bounds a hung server. DROP DATABASE waits for a
// checkpoint that flushes the whole cluster, which on a loaded CI runner can
// take well past the few seconds it needs on an idle one.
const isolatedDBTimeout = 10 * time.Minute

// staleIsolatedDBAge is far longer than any test binary may run, so a
// database this old was left behind by a panic or a -timeout kill.
const staleIsolatedDBAge = 6 * time.Hour

var isolatedDBName = regexp.MustCompile(`^multica_test_([0-9]+)_[0-9a-f]{32}$`)

var isolatedTemplate struct {
	sync.Mutex
	connString string
	name       string
}

// staleIsolatedDB reports whether name is an isolated test database created
// more than staleIsolatedDBAge before now. Other names are never stale.
func staleIsolatedDB(name string, now time.Time) bool {
	match := isolatedDBName.FindStringSubmatch(name)
	if match == nil {
		return false
	}
	created, err := strconv.ParseInt(match[1], 10, 64)
	if err != nil {
		return false
	}
	return now.Sub(time.Unix(created, 0)) > staleIsolatedDBAge
}

// sweepStaleIsolatedDBs drops leaked isolated databases that nobody is
// connected to. Failures are reported and never block the caller's tests.
func sweepStaleIsolatedDBs(ctx context.Context, admin *pgxpool.Pool, now time.Time) {
	rows, err := admin.Query(ctx, `SELECT d.datname FROM pg_database d
		WHERE d.datname LIKE 'multica\_test\_%'
		  AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datname = d.datname)`)
	if err != nil {
		fmt.Fprintf(os.Stderr, "list stale isolated test databases: %v\n", err)
		return
	}
	names, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		fmt.Fprintf(os.Stderr, "list stale isolated test databases: %v\n", err)
		return
	}
	for _, name := range names {
		if !staleIsolatedDB(name, now) {
			continue
		}
		// Without FORCE, a database someone connected to meanwhile survives.
		if _, err := admin.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{name}.Sanitize()); err != nil {
			fmt.Fprintf(os.Stderr, "drop stale isolated test database %s: %v\n", name, err)
		}
	}
}

// IsolatedDB creates an empty database on the explicitly supplied test server
// and applies the normal migration command, including its hooks and conditions.
// The role must have CREATEDB. Call from within the server source tree; cleanup
// closes the pool before dropping the database, after callers' fixture cleanups.
// Unlike workspace fixtures, this also isolates queries that scan all workspaces.
func IsolatedDB(t *testing.T, dsn string) *pgxpool.Pool {
	t.Helper()
	if dsn == "" {
		t.Fatal("isolated database requires an explicit disposable test DSN")
	}
	ctx, cancel := context.WithTimeout(context.Background(), isolatedDBTimeout)
	defer cancel()
	admin, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal("invalid test database configuration")
	}
	t.Cleanup(admin.Close)
	pool, drop, err := OpenIsolatedDB(admin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := drop(); err != nil {
			t.Error(err)
		}
	})
	return pool
}

// OpenIsolatedDB supports both TestMain and individual tests. The supplied
// pool is used only for database administration. Call drop before closing it.
// No fixture or migration may fall back to the caller's application database.
func OpenIsolatedDB(admin *pgxpool.Pool) (*pgxpool.Pool, func() error, error) {
	ctx, cancel := context.WithTimeout(context.Background(), isolatedDBTimeout)
	defer cancel()
	// A panic or -timeout kill skips drop; the creation time in the name
	// lets a later run remove what such a run left behind.
	now := time.Now()
	sweepStaleIsolatedDBs(ctx, admin, now)
	templateName, err := isolatedTemplateDatabase(ctx, admin)
	if err != nil {
		return nil, nil, err
	}
	name := fmt.Sprintf("multica_test_%d_%s", now.Unix(), strings.ReplaceAll(uuid.NewString(), "-", ""))
	ident := pgx.Identifier{name}.Sanitize()
	dsn, err := isolatedDatabaseDSN(admin.Config().ConnString(), name)
	if err != nil {
		return nil, nil, errors.New("invalid isolated test database configuration")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil || cfg.ConnConfig.Database != name {
		return nil, nil, errors.New("refusing to use a non-isolated database")
	}
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+ident+" TEMPLATE "+pgx.Identifier{templateName}.Sanitize()); err != nil {
		return nil, nil, fmt.Errorf("create isolated test database (requires CREATEDB): %w", err)
	}
	var pool *pgxpool.Pool
	drop := func() error {
		if pool != nil {
			pool.Close()
		}
		ctx, cancel := context.WithTimeout(context.Background(), isolatedDBTimeout)
		defer cancel()
		if _, err := admin.Exec(ctx, "DROP DATABASE "+ident+" WITH (FORCE)"); err != nil {
			return fmt.Errorf("drop isolated database %s: %w", name, err)
		}
		return nil
	}
	pool, err = pgxpool.NewWithConfig(ctx, cfg)
	var actual string
	if err != nil || pool.QueryRow(ctx, "SELECT current_database()").Scan(&actual) != nil || actual != name {
		return nil, nil, errors.Join(errors.New("could not verify isolated test database"), drop())
	}
	if err := migrateIsolatedDB(dsn); err != nil {
		return nil, nil, errors.Join(err, drop())
	}
	return pool, drop, nil
}

// isolatedTemplateDatabase migrates one disposable database per test process.
// Cloning that schema is much faster than replaying the full migration history
// for every isolated fixture, and avoids several migrations competing for disk
// bandwidth on the same Postgres instance.
func isolatedTemplateDatabase(ctx context.Context, admin *pgxpool.Pool) (string, error) {
	connString := admin.Config().ConnString()
	isolatedTemplate.Lock()
	defer isolatedTemplate.Unlock()
	if isolatedTemplate.name != "" && isolatedTemplate.connString == connString {
		return isolatedTemplate.name, nil
	}
	now := time.Now()
	name := fmt.Sprintf("multica_test_%d_%s", now.Unix(), strings.ReplaceAll(uuid.NewString(), "-", ""))
	ident := pgx.Identifier{name}.Sanitize()
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+ident+" TEMPLATE template0"); err != nil {
		return "", fmt.Errorf("create isolated migration template: %w", err)
	}
	dsn, err := isolatedDatabaseDSN(connString, name)
	if err != nil {
		_, _ = admin.Exec(context.Background(), "DROP DATABASE IF EXISTS "+ident+" WITH (FORCE)")
		return "", err
	}
	if err := migrateIsolatedDB(dsn); err != nil {
		_, _ = admin.Exec(context.Background(), "DROP DATABASE IF EXISTS "+ident+" WITH (FORCE)")
		return "", fmt.Errorf("migrate isolated test template: %w", err)
	}
	isolatedTemplate.connString = connString
	isolatedTemplate.name = name
	return name, nil
}

func migrateIsolatedDB(targetDSN string) error {
	root, err := os.Getwd()
	if err != nil {
		return err
	}
	for {
		if _, err := os.Stat(filepath.Join(root, "cmd", "migrate", "main.go")); err == nil {
			break
		}
		parent := filepath.Dir(root)
		if parent == root {
			return errors.New("server source directory not found for test database migrations")
		}
		root = parent
	}
	// Only the child receives the new DSN. Changing the process environment
	// would redirect other tests that are still using the shared database.
	migrateCtx, migrateCancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer migrateCancel()
	// Execute the migrator directly so cancellation terminates it, rather
	// than just the parent go-run process while the migrator keeps running.
	dir, err := os.MkdirTemp("", "multica-test-migrate-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	binary := filepath.Join(dir, "migrate.exe")
	build := exec.CommandContext(migrateCtx, "go", "build", "-o", binary, "./cmd/migrate")
	build.Dir = root
	if output, err := build.CombinedOutput(); err != nil {
		return fmt.Errorf("build test database migrator: %w\n%s", err, output)
	}
	cmd := exec.CommandContext(migrateCtx, binary, "up")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "DATABASE_URL="+targetDSN)
	if output, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("migrate isolated test database: %w\n%s", err, output)
	}
	return nil
}

func isolatedDatabaseDSN(dsn, name string) (string, error) {
	if strings.HasPrefix(dsn, "postgres://") || strings.HasPrefix(dsn, "postgresql://") {
		u, err := url.Parse(dsn)
		if err != nil {
			return "", err
		}
		u.Path, u.RawPath = "/"+name, ""
		q := u.Query()
		// Both spellings override the URL path in pgx.
		q.Del("database")
		q.Del("dbname")
		u.RawQuery = q.Encode()
		return u.String(), nil
	}
	// In keyword/value DSNs the last database setting wins. name contains
	// only the generated prefix, digits and hex digits, so needs no value escaping.
	return dsn + " dbname=" + name, nil
}
