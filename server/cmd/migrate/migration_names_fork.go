package main

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"
)

// A renamed migration is recorded under every name it has had. The current
// build then finds the new name on a database an older build migrated, and an
// older build finds the old name on a database this one migrated, so neither
// direction runs a migration twice.

// formerNames is renamedMigrations by current name.
var formerNames = func() map[string]string {
	former := make(map[string]string, len(renamedMigrations))
	for old, current := range renamedMigrations {
		former[current] = old
	}
	return former
}()

// recordedNames lists the names version is recorded under.
func recordedNames(version string) []string {
	if old, ok := formerNames[version]; ok {
		return []string{version, old}
	}
	return []string{version}
}

// syncRenamedMigrations completes the records of renamed migrations: where only
// one of the two names is recorded it adds the other with the same applied_at.
// It removes nothing, and a second run changes nothing. The caller must hold
// the migration lock and pass the connection that holds it.
func syncRenamedMigrations(ctx context.Context, conn *pgxpool.Conn, tableIdent string) error {
	from := make([]string, 0, 2*len(renamedMigrations))
	to := make([]string, 0, 2*len(renamedMigrations))
	for old, current := range renamedMigrations {
		from = append(from, old, current)
		to = append(to, current, old)
	}
	if _, err := conn.Exec(ctx, fmt.Sprintf(`
		INSERT INTO %[1]s (version, applied_at)
		SELECT renamed.other, recorded.applied_at
		FROM unnest($1::text[], $2::text[]) AS renamed(version, other)
		JOIN %[1]s AS recorded ON recorded.version = renamed.version
		ON CONFLICT (version) DO NOTHING
	`, tableIdent), from, to); err != nil {
		return fmt.Errorf("sync renamed migrations: %w", err)
	}
	return nil
}

// recordMigrationSQL and forgetMigrationSQL take recordedNames as $1, so all
// names of a migration are recorded or removed in one statement. A name already
// recorded is an error, as it is for upstream's single insert: after the sync a
// pending migration has none of its names recorded.
func recordMigrationSQL(tableIdent string) string {
	return fmt.Sprintf("INSERT INTO %s (version) SELECT unnest($1::text[])", tableIdent)
}

func forgetMigrationSQL(tableIdent string) string {
	return fmt.Sprintf("DELETE FROM %s WHERE version = ANY($1::text[])", tableIdent)
}
