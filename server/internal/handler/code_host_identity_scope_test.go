package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A GitLab token that signs in but cannot read repositories over Git is refused
// at binding, naming the scope to add, instead of binding and failing with an
// empty 403 on the first checkout (VTX-324).
func TestCodeHostIdentityRefusesTokenWithoutRepositoryScope(t *testing.T) {
	t.Cleanup(allowLoopbackVCSInstances(t))
	const origin = "https://identity.example.test"
	const readAPIToken = "fixture-read-api-only"
	const repositoryToken = "fixture-repository-reader"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	gitlab := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v4/user":
			token := r.Header.Get("PRIVATE-TOKEN")
			if token != readAPIToken && token != repositoryToken {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Write([]byte(`{"username":"alice"}`))
		case "/api/v4/personal_access_tokens/self":
			switch r.Header.Get("Authorization") {
			case "Bearer " + readAPIToken:
				w.Write([]byte(`{"scopes":["read_api"]}`))
			case "Bearer " + repositoryToken:
				w.Write([]byte(`{"scopes":["read_api","read_repository"]}`))
			default:
				w.WriteHeader(http.StatusUnauthorized)
			}
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer gitlab.Close()
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Identity Scope", "identity-scope-"+uuid.NewString())
	user := dbfx.User(t, "Member", "identity-scope-member@example.test")
	dbfx.Member(t, ws, user, "member")
	dbfx.Cleanup(t, `DELETE FROM user_code_host_token WHERE user_id = $1`, user)
	connID := dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "provider": "gitlab", "instance_url": gitlab.URL, "auth_mode": "personal", "access_token_encrypted": "", "webhook_secret_encrypted": "fixture", "account_login": ""})
	h := &Handler{Queries: testHandler.Queries, PoissonAccounts: poissonaccount.FromEnv(testPool, origin, origin)}
	if h.PoissonAccounts == nil {
		t.Fatal("secure deployment disabled")
	}
	member, err := h.Queries.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: parseUUID(user), WorkspaceID: parseUUID(ws)})
	if err != nil {
		t.Fatal(err)
	}
	request := func(body string) *http.Request {
		t.Helper()
		u, err := h.Queries.GetUser(ctx, parseUUID(user))
		if err != nil {
			t.Fatal(err)
		}
		token, err := h.issueJWT(u, true)
		if err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		if err := auth.SetAuthCookies(w, token); err != nil {
			t.Fatal(err)
		}
		path := "/api/workspaces/" + ws + "/vcs/connections/" + connID + "/identity"
		r := httptest.NewRequest(http.MethodPut, origin+path, strings.NewReader(body))
		r.Header.Set("X-User-ID", user)
		for _, cookie := range w.Result().Cookies() {
			r.AddCookie(cookie)
			if cookie.Name == auth.SessionCSRFCookieName {
				r.Header.Set(auth.CSRFHeaderName, cookie.Value)
			}
		}
		route := chi.NewRouteContext()
		route.URLParams.Add("id", ws)
		route.URLParams.Add("connectionId", connID)
		r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route))
		return r.WithContext(middleware.SetMemberContext(r.Context(), ws, member))
	}
	w := httptest.NewRecorder()
	h.CodeHostIdentity(w, request(`{"token":"`+readAPIToken+`"}`))
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "read_repository") {
		t.Fatalf("read_api-only token returned %d %s", w.Code, w.Body.String())
	}
	if _, _, err := h.PoissonAccounts.CodeHostToken(ctx, user, vcs.NormalizeInstanceURL(gitlab.URL)); err == nil {
		t.Fatal("a token without repository read access was bound")
	}
	w = httptest.NewRecorder()
	h.CodeHostIdentity(w, request(`{"token":"`+repositoryToken+`"}`))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"login":"alice"`) {
		t.Fatalf("repository-reading token returned %d %s", w.Code, w.Body.String())
	}
}
