package handler

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A relayed Gitea connection is read directly with its board token: the
// station's repository activity only speaks GitLab, so routing Gitea through
// the relay left the repository permanently unconfigured even after an admin
// stored the board token.
func TestRepositoryActivityRelayedGiteaUsesBoardTokenDirectly(t *testing.T) {
	const board = "fixture-relayed-gitea-board-token"
	var requests atomic.Int32
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Header.Get("Authorization") != "token "+board {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/v1/repos/org/repo/commits", "/api/v1/repos/org/repo/pulls":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, "[]")
		default:
			http.NotFound(w, r)
		}
	}))
	defer host.Close()

	ws := dbfx.Workspace(t, "Relayed Gitea", "relayed-gitea-"+uuid.NewString(), testutil.Cols{
		"repos": fmt.Sprintf(`[{"url":%q}]`, host.URL+"/org/repo"),
	})
	user := dbfx.User(t, "Relayed reader", "relayed-gitea-reader@example.test")
	dbfx.Member(t, ws, user, "member")
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"workspace_id": ws, "id": uuid.NewString(), "name": "test", "credential_hash": "fixture", "platform": "linux"})
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	sealedBoard, err := box.Seal([]byte(board))
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": ws, "relay_id": station, "provider": "gitea", "instance_url": host.URL,
		"auth_mode": "personal", "access_token_encrypted": "",
		"webhook_secret_encrypted": "fixture", "account_login": "",
		"board_token_encrypted": base64.StdEncoding.EncodeToString(sealedBoard), "board_account_login": "board-reader",
	})
	dbfx.Cleanup(t, `DELETE FROM user_code_host_token WHERE user_id = $1`, user)

	h := &Handler{DB: testPool, Queries: testHandler.Queries, VCSSecretBox: box, cfg: Config{VCSIntegrationEnabled: true}}
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(h.Queries, "id"))
		h.RegisterRepositoryActivity(r)
	})
	prefix := "/api/workspaces/" + ws + "/repository-activity"
	call := func(path string) map[string]any {
		t.Helper()
		req := newRequest("GET", path, nil)
		req.Header.Set("X-User-ID", user)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != 200 {
			t.Fatalf("%s: got %d %s want 200", path, w.Code, w.Body.String())
		}
		if strings.Contains(w.Body.String(), board) {
			t.Fatal("response leaked the board token")
		}
		var data map[string]any
		if w.Body.Len() > 0 {
			_ = json.Unmarshal(w.Body.Bytes(), &data)
		}
		return data
	}

	list := call(prefix)
	rows := list["repositories"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["status"] != "ready" {
		t.Fatalf("board token did not ready the relayed Gitea repository: %v", rows)
	}
	id := rows[0].(map[string]any)["id"].(string)
	call(prefix + "/" + id + "?since=2026-01-01T00:00:00Z&until=2026-01-02T00:00:00Z")
	if requests.Load() == 0 {
		t.Fatal("board read never reached the Gitea host")
	}
}

// A relayed GitLab connection keeps using the relay: the server cannot reach
// the host directly, so the relay route must stay in place.
func TestRepositorySourcesRelayedGitLabKeepsRelay(t *testing.T) {
	ws := db.Workspace{ID: parseUUID(testWorkspaceID), Repos: []byte(`[{"url":"https://git.example.test/group/repo"}]`)}
	relayID := parseUUID(uuid.NewString())
	conns := []db.VcsConnection{{
		Provider: "gitlab", InstanceUrl: "https://git.example.test", RelayID: relayID,
		AccessTokenEncrypted: "", BoardTokenEncrypted: "sealed", AuthMode: "personal",
	}}
	src, err := repositorySources(ws, conns, nil, true)
	if err != nil || len(src) != 1 {
		t.Fatal(src, err)
	}
	if src[0].relayConnection == nil || src[0].base != "" {
		t.Fatalf("relayed GitLab lost its relay route: %+v", src[0])
	}
}
