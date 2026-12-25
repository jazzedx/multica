// Package platformadmin owns the instance-wide platform administrator role
// (VTX-345). A platform administrator is decoupled from every workspace: the
// deployment config names the immutable roots, and the roots appoint or remove
// the rest through the global_admin table.
package platformadmin

import (
	"context"
	"log/slog"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Querier is the part of the database handle resolving the roots needs.
type Querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// Roots is the immutable set of platform root user ids the deployment config
// named. Roots are platform administrators and the only people who may appoint
// or remove other platform administrators.
type Roots struct {
	ids []string
	set map[string]struct{}
}

// ParseEmails splits the configured comma-separated list into trimmed,
// lower-cased, de-duplicated emails, keeping their order.
func ParseEmails(raw string) []string {
	emails := []string{}
	seen := map[string]bool{}
	for _, part := range strings.Split(raw, ",") {
		email := strings.ToLower(strings.TrimSpace(part))
		if email == "" || seen[email] {
			continue
		}
		seen[email] = true
		emails = append(emails, email)
	}
	return emails
}

// RootsFromIDs builds a Roots set from user ids (tests and ResolveRoots).
func RootsFromIDs(ids ...string) Roots {
	roots := Roots{}
	for _, id := range ids {
		if id == "" {
			continue
		}
		if roots.set == nil {
			roots.set = map[string]struct{}{}
		}
		if _, ok := roots.set[id]; ok {
			continue
		}
		roots.set[id] = struct{}{}
		roots.ids = append(roots.ids, id)
	}
	return roots
}

// ResolveRoots turns the configured emails into the user ids they name. An
// email with no registered account is logged and skipped so one typo cannot
// stop the server; an empty configuration disables platform administrator
// management and is logged once.
func ResolveRoots(ctx context.Context, db Querier, emails []string) Roots {
	if len(emails) == 0 {
		slog.Warn("platformadmin: MULTICA_PLATFORM_ROOT_EMAILS is empty; platform admin management disabled")
		return Roots{}
	}
	if db == nil {
		slog.Warn("platformadmin: no database available to resolve platform root emails")
		return Roots{}
	}
	rows, err := db.Query(ctx, `SELECT id::text, lower(email) FROM "user" WHERE lower(email) = ANY($1::text[])`, emails)
	if err != nil {
		slog.Warn("platformadmin: resolve platform root emails failed", "error", err)
		return Roots{}
	}
	defer rows.Close()
	byEmail := map[string]string{}
	for rows.Next() {
		var id, email string
		if err := rows.Scan(&id, &email); err != nil {
			slog.Warn("platformadmin: resolve platform root emails failed", "error", err)
			return Roots{}
		}
		byEmail[email] = id
	}
	if err := rows.Err(); err != nil {
		slog.Warn("platformadmin: resolve platform root emails failed", "error", err)
		return Roots{}
	}
	ids := []string{}
	for _, email := range emails {
		id, ok := byEmail[email]
		if !ok {
			slog.Warn("platformadmin: root email is not registered", "email", email)
			continue
		}
		ids = append(ids, id)
	}
	return RootsFromIDs(ids...)
}

// Has reports whether userID is one of the configured roots.
func (r Roots) Has(userID string) bool {
	if userID == "" || r.set == nil {
		return false
	}
	_, ok := r.set[userID]
	return ok
}

// IDs returns the root user ids in ascending order, so list output is stable.
func (r Roots) IDs() []string {
	ids := append([]string(nil), r.ids...)
	sort.Strings(ids)
	return ids
}
