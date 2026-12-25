package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

// A direct (non-relay) code host connected in personal mode holds no token of
// its own: each member binds theirs under Settings -> Identity. Repository
// activity must resolve that member token, otherwise every personal-mode
// repository reads "unconfigured" and no statistics ever load.
func TestRepositoryActivityDirectPersonalIdentity(t *testing.T) {
	const origin = "https://app.example.test"
	const personal = "fixture-personal-access"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("JWT_SECRET", strings.Repeat("s", 40))
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")

	var requests atomic.Int32
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Header.Get("Authorization") != "token "+personal {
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

	ws := dbfx.Workspace(t, "Personal activity", "personal-activity-"+uuid.NewString(), testutil.Cols{
		"repos": fmt.Sprintf(`[{"url":%q}]`, host.URL+"/org/repo"),
	})
	user := dbfx.User(t, "Bound member", "personal-activity-bound@example.test")
	peer := dbfx.User(t, "Unbound member", "personal-activity-peer@example.test")
	dbfx.Member(t, ws, user, "member")
	dbfx.Member(t, ws, peer, "member")
	dbfx.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": ws, "provider": "gitea", "instance_url": host.URL,
		"auth_mode": "personal", "access_token_encrypted": "",
		"webhook_secret_encrypted": "fixture", "account_login": "",
	})
	dbfx.Cleanup(t, `DELETE FROM user_code_host_token WHERE user_id = ANY(ARRAY[$1,$2]::uuid[])`, user, peer)

	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{DB: testPool, Queries: testHandler.Queries, VCSSecretBox: box, PoissonAccounts: poissonaccount.FromEnv(testPool, origin, origin), cfg: Config{VCSIntegrationEnabled: true}}
	if h.PoissonAccounts == nil {
		t.Fatal("secure deployment disabled")
	}
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(h.Queries, "id"))
		h.RegisterRepositoryActivity(r)
	})
	prefix := "/api/workspaces/" + ws + "/repository-activity"
	call := func(path, member string, code int) (map[string]any, string) {
		t.Helper()
		req := newRequest("GET", path, nil)
		req.Header.Set("X-User-ID", member)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("%s as %s: got %d %s want %d", path, member, w.Code, w.Body.String(), code)
		}
		var data map[string]any
		if strings.Contains(w.Body.String(), personal) {
			t.Fatal("response leaked the member token")
		}
		if w.Body.Len() > 0 {
			_ = json.Unmarshal(w.Body.Bytes(), &data)
		}
		return data, w.Body.String()
	}
	repoStatus := func(member string) string {
		t.Helper()
		list, _ := call(prefix, member, 200)
		rows := list["repositories"].([]any)
		if len(rows) != 1 {
			t.Fatalf("unexpected repository list %v", rows)
		}
		return rows[0].(map[string]any)["status"].(string)
	}

	// No binding yet: the source is unconfigured and never reaches the provider.
	if got := repoStatus(user); got != "unconfigured" {
		t.Fatalf("unbound personal connection reported %q", got)
	}
	list, _ := call(prefix, user, 200)
	id := list["repositories"].([]any)[0].(map[string]any)["id"].(string)
	before := requests.Load()
	call(prefix+"/"+id+"?since=2026-01-01T00:00:00Z&until=2026-01-02T00:00:00Z", user, 403)
	if requests.Load() != before {
		t.Fatal("denied request reached the provider")
	}

	// The bound member's own token is used.
	if err := h.PoissonAccounts.SetCodeHostToken(context.Background(), user, vcs.NormalizeInstanceURL(host.URL), "gitea", "alice", personal); err != nil {
		t.Fatal(err)
	}
	if got := repoStatus(user); got != "ready" {
		t.Fatalf("bound personal connection reported %q, want ready", got)
	}
	view, _ := call(prefix+"/"+id+"?since=2026-01-01T00:00:00Z&until=2026-01-02T00:00:00Z", user, 200)
	if view["summary"].(map[string]any)["commits"] != float64(0) {
		t.Fatalf("unexpected activity %v", view["summary"])
	}

	// Another member cannot borrow it.
	if got := repoStatus(peer); got != "unconfigured" {
		t.Fatalf("peer with no binding reported %q", got)
	}
	before = requests.Load()
	call(prefix+"/"+id+"?since=2026-01-01T00:00:00Z&until=2026-01-02T00:00:00Z", peer, 403)
	if requests.Load() != before {
		t.Fatal("peer borrowed the member token")
	}

	// Removing the binding returns the source to unconfigured.
	if err := h.PoissonAccounts.DeleteCodeHostToken(context.Background(), user, vcs.NormalizeInstanceURL(host.URL)); err != nil {
		t.Fatal(err)
	}
	if got := repoStatus(user); got != "unconfigured" {
		t.Fatalf("connection stayed %q after the binding was removed", got)
	}
}
