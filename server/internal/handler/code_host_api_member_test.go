package handler

import (
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/pullrequest"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestMemberSharedCodeHostCall(t *testing.T) {
	conn := db.VcsConnection{ID: pgtype.UUID{Bytes: [16]byte{1}, Valid: true}, Provider: "gitlab", InstanceUrl: "https://gitlab.example.test", AuthMode: "fixed"}
	other := db.VcsConnection{ID: pgtype.UUID{Bytes: [16]byte{2}, Valid: true}, Provider: "gitlab", InstanceUrl: "https://other.example.test", AuthMode: "fixed"}
	conns := []db.VcsConnection{conn, other}
	registered := []string{"https://gitlab.example.test/team/core.git", "https://other.example.test/team/side.git"}
	for _, c := range []struct {
		method, path string
		want         bool
	}{
		{"GET", "projects/team%2Fcore/merge_requests", true},
		{"GET", "projects/TEAM%2FCORE", true},
		{"GET", "groups/team/projects?per_page=100", true},
		{"GET", "groups/team/members", false},
		{"GET", "projects/team%2Fside/merge_requests", false},
		{"GET", "projects/42", false},
		{"GET", "user", false},
		{"DELETE", "projects/team%2Fcore", false},
		{"PUT", "projects/team%2Fcore/protected_branches/main", false},
		{"POST", "projects/team%2Fcore/members", false},
	} {
		in := pullrequest.APIRequest{Method: c.method, Path: c.path}
		if got := memberSharedCodeHostCall(conns, conn, in, registered); got != c.want {
			t.Errorf("%s %s: got %v want %v", c.method, c.path, got, c.want)
		}
	}
}
