package gitlabtask

import (
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
	"testing"
)

func TestRecheckProjectBinding(t *testing.T) {
	c := db.VcsConnection{Provider: "gitlab", InstanceUrl: "https://git.example.test", AuthMode: "personal"}
	a := Access{Connection: c, Project: "p", Scope: Scope{Source: "member/repo", Target: "team/repo"}}
	repos := Paths{"member/repo": true, "team/repo": true}
	if !a.Current([]db.VcsConnection{c}, "p", repos) {
		t.Fatal("valid grant rejected")
	}
	if a.Current([]db.VcsConnection{c}, "other", repos) || a.Current(nil, "p", repos) {
		t.Fatal("accepted a moved project or removed connection")
	}
	c.InstanceUrl = "https://other.example.test"
	if a.Current([]db.VcsConnection{c}, "p", repos) {
		t.Fatal("accepted a replaced connection")
	}
	delete(repos, "team/repo")
	if a.Current([]db.VcsConnection{a.Connection}, "p", repos) {
		t.Fatal("accepted removed target")
	}
	auth := wire.Auth{Mode: "token", Username: "fixture", Secret: "before"}
	changed := auth
	changed.Secret = "after"
	if !SameIdentity(auth, auth) || SameIdentity(auth, changed) {
		t.Fatal("credential change not detected")
	}
}
