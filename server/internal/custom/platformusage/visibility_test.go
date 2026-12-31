package platformusage

import (
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
)

func TestVisibilityRequiresResolvedViewer(t *testing.T) {
	for _, v := range []BoardView{{}, {platform: true}, {user: pgtype.UUID{Valid: true}}} {
		ctx := v.Context(t.Context())
		if _, err := Reader(nil).Query(ctx, "SELECT 1"); err == nil {
			t.Fatal("query should require a resolved viewer")
		}
		if err := Reader(nil).QueryRow(ctx, "SELECT 1").Scan(); err == nil {
			t.Fatal("row query should require a resolved viewer")
		}
	}
}

func TestVisibleQueryBindsScopeAfterOptionalArguments(t *testing.T) {
	v := BoardView{user: pgtype.UUID{Valid: true}, workspace: pgtype.UUID{Valid: true}, agents: []pgtype.UUID{}}
	for _, platform := range []bool{false, true} {
		v.platform = platform
		for _, totals := range []bool{false, true} {
			query, args, err := visibleQuery(v.Context(t.Context()), "SELECT id FROM issue WHERE ($1::uuid[] IS NULL OR id=ANY($1));\n", []any{nil}, totals)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(query, "$2::uuid AS user_id") || !strings.Contains(query, "$6::boolean AS totals") || strings.Contains(query, ";") {
				t.Fatal("unexpected parameter positions or nested statement terminator")
			}
			if len(args) != 6 || args[0] != nil || args[1] != v.user || args[2] != v.workspace || args[3] != platform || args[5] != (platform && totals) {
				t.Fatal("unexpected bound scope")
			}
		}
	}
}
