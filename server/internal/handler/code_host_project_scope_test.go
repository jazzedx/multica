package handler

import (
	"testing"

	"github.com/google/uuid"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestProjectRepoPathAcceptsSameHostAlternateSchemeAndPort(t *testing.T) {
	conn := db.VcsConnection{
		ID:          parseUUID(uuid.NewString()),
		Provider:    "gitlab",
		InstanceUrl: "https://10.8.90.144:8443",
		AuthMode:    "personal",
	}
	conns := []db.VcsConnection{conn}
	cases := []struct {
		raw  string
		want string
		ok   bool
	}{
		{"https://10.8.90.144:8443/inteplm-v20/inteplm-configbom-v20.git", "inteplm-v20/inteplm-configbom-v20", true},
		{"http://10.8.90.144/inteplm-v20/inteplm-configbom-v20.git", "inteplm-v20/inteplm-configbom-v20", true},
		{"http://10.8.90.144/inteplm-v20/inteplm-frontend/inteplm-app-website.git", "inteplm-v20/inteplm-frontend/inteplm-app-website", true},
		{"http://10.8.90.145/inteplm-v20/inteplm-configbom-v20.git", "", false},
		{"http://10.8.90.144/", "", false},
	}
	for _, c := range cases {
		got, ok := projectRepoPath(conns, conn, c.raw)
		if ok != c.ok || got != c.want {
			t.Errorf("projectRepoPath(%q) = %q, %v; want %q, %v", c.raw, got, ok, c.want, c.ok)
		}
	}
}

func TestProjectRepoPathStaysOnItsConnection(t *testing.T) {
	gitlab := db.VcsConnection{
		ID:          parseUUID(uuid.NewString()),
		Provider:    "gitlab",
		InstanceUrl: "https://10.8.90.144:8443",
		AuthMode:    "personal",
	}
	gitea := db.VcsConnection{
		ID:          parseUUID(uuid.NewString()),
		Provider:    "gitea",
		InstanceUrl: "https://vertex-gitea.poissonsoft.com",
		AuthMode:    "personal",
	}
	conns := []db.VcsConnection{gitlab, gitea}
	if _, ok := projectRepoPath(conns, gitlab, "https://vertex-gitea.poissonsoft.com/Vertex-Harness/multica.git"); ok {
		t.Fatal("a repository on another connection must not scope the GitLab task")
	}
	if got, ok := projectRepoPath(conns, gitea, "https://vertex-gitea.poissonsoft.com/Vertex-Harness/multica.git"); !ok || got != "Vertex-Harness/multica" {
		t.Fatalf("gitea project repo path = %q, %v", got, ok)
	}
}

func TestCodeHostRepoByHostRejectsAmbiguousHosts(t *testing.T) {
	a := db.VcsConnection{
		ID:          parseUUID(uuid.NewString()),
		Provider:    "gitlab",
		InstanceUrl: "https://git.example.test:8443",
		AuthMode:    "personal",
	}
	b := db.VcsConnection{
		ID:          parseUUID(uuid.NewString()),
		Provider:    "gitlab",
		InstanceUrl: "https://git.example.test:9443",
		AuthMode:    "personal",
	}
	if _, _, ok := codeHostRepoByHost([]db.VcsConnection{a, b}, "http://git.example.test/group/app.git"); ok {
		t.Fatal("two connections on one hostname must not be guessed")
	}
	if c, path, ok := codeHostRepoByHost([]db.VcsConnection{a}, "http://git.example.test/group/app.git"); !ok || c.ID != a.ID || path != "group/app" {
		t.Fatalf("single connection match = %v %q %v", c.ID, path, ok)
	}
}
