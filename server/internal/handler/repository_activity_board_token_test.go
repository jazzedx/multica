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
)

// A board service token is the fixed read credential a workspace's admin
// stores, so the repository and board reads keep working for members who never
// bound a personal token: that empty-board case is what it exists to remove.
func TestRepositoryActivityBoardServiceToken(t *testing.T) {
	const board = "fixture-board-service-token"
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

	ws := dbfx.Workspace(t, "Board token", "board-token-"+uuid.NewString(), testutil.Cols{
		"repos": fmt.Sprintf(`[{"url":%q}]`, host.URL+"/org/repo"),
	})
	user := dbfx.User(t, "Unbound reader", "board-token-reader@example.test")
	peer := dbfx.User(t, "Unbound peer", "board-token-peer@example.test")
	dbfx.Member(t, ws, user, "member")
	dbfx.Member(t, ws, peer, "member")
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	sealedBoard, err := box.Seal([]byte(board))
	if err != nil {
		t.Fatal(err)
	}
	// Personal mode is the case the board token exists for: the connection
	// itself holds no token, and neither member bound one.
	dbfx.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": ws, "provider": "gitea", "instance_url": host.URL,
		"auth_mode": "personal", "access_token_encrypted": "",
		"webhook_secret_encrypted": "fixture", "account_login": "",
		"board_token_encrypted": base64.StdEncoding.EncodeToString(sealedBoard), "board_account_login": "board-reader",
	})
	dbfx.Cleanup(t, `DELETE FROM user_code_host_token WHERE user_id = ANY(ARRAY[$1,$2]::uuid[])`, user, peer)

	h := &Handler{DB: testPool, Queries: testHandler.Queries, VCSSecretBox: box, cfg: Config{VCSIntegrationEnabled: true}}
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(h.Queries, "id"))
		h.RegisterRepositoryActivity(r)
	})
	prefix := "/api/workspaces/" + ws + "/repository-activity"
	call := func(path, member string, code int) map[string]any {
		t.Helper()
		req := newRequest("GET", path, nil)
		req.Header.Set("X-User-ID", member)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("%s as %s: got %d %s want %d", path, member, w.Code, w.Body.String(), code)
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

	// Both members read the board without any personal binding.
	for _, member := range []string{user, peer} {
		list := call(prefix, member, 200)
		rows := list["repositories"].([]any)
		if len(rows) != 1 || rows[0].(map[string]any)["status"] != "ready" {
			t.Fatalf("board token did not ready the repository for %s: %v", member, rows)
		}
		id := rows[0].(map[string]any)["id"].(string)
		call(prefix+"/"+id+"?since=2026-01-01T00:00:00Z&until=2026-01-02T00:00:00Z", member, 200)
	}
	if requests.Load() == 0 {
		t.Fatal("board reads never reached the provider")
	}

	// Clearing the token puts the source back to per-member readiness.
	if _, err := testPool.Exec(t.Context(),
		`UPDATE vcs_connection SET board_token_encrypted = '' WHERE workspace_id = $1`, ws); err != nil {
		t.Fatal(err)
	}
	list := call(prefix, user, 200)
	if rows := list["repositories"].([]any); rows[0].(map[string]any)["status"] != "unconfigured" {
		t.Fatalf("cleared board token left the repository %v", rows[0])
	}
}

// The board token is read-only: a push to a personal-mode code host still
// refuses when the requesting member bound no token, so commits stay credited
// to the member who asked for them.
func TestBoardServiceTokenDoesNotAuthorizeWrites(t *testing.T) {
	ws := dbfx.Workspace(t, "Board token writes", "board-token-writes-"+uuid.NewString(), testutil.Cols{})
	user := dbfx.User(t, "Writer", "board-token-writer@example.test")
	dbfx.Member(t, ws, user, "member")
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	sealedBoard, err := box.Seal([]byte("board-service-secret"))
	if err != nil {
		t.Fatal(err)
	}
	connID := dbfx.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": ws, "provider": "gitea", "instance_url": "https://gitea-board-writes.test",
		"auth_mode": "personal", "access_token_encrypted": "",
		"webhook_secret_encrypted": "fixture", "account_login": "",
		"board_token_encrypted": base64.StdEncoding.EncodeToString(sealedBoard), "board_account_login": "board-reader",
	})
	conn, err := testHandler.Queries.GetVCSConnectionByID(t.Context(), parseUUID(connID))
	if err != nil {
		t.Fatal(err)
	}
	if conn.BoardTokenEncrypted == "" {
		t.Fatal("fixture did not store the board token")
	}
	h := &Handler{DB: testPool, Queries: testHandler.Queries, VCSSecretBox: box}

	if _, err := h.relayGitAuth(t.Context(), conn, user); err == nil {
		t.Fatal("a board token must not stand in for the member's own write credential")
	}
}
