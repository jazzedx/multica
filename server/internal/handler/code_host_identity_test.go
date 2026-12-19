package handler

import (
	"bytes"
	"context"
	"errors"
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

// A direct connection in personal mode calls the code host API with the
// requesting member's own bound token.
func TestCodeHostAPIDirectPersonal(t *testing.T) {
	const origin = "https://identity.example.test"
	const bound = "fixture-member-token"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	gitea := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/user" || r.Header.Get("Authorization") != "token "+bound {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"id":1,"login":"alice"}`))
	}))
	defer gitea.Close()
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Identity API", "identity-api-"+uuid.NewString())
	user := dbfx.User(t, "Member", "identity-api-member@example.test")
	dbfx.Member(t, ws, user, "member")
	dbfx.Cleanup(t, `DELETE FROM user_code_host_token WHERE user_id = $1`, user)
	dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "provider": "gitea", "instance_url": gitea.URL, "auth_mode": "personal", "access_token_encrypted": "", "webhook_secret_encrypted": "fixture", "account_login": ""})
	h := &Handler{Queries: testHandler.Queries, PoissonAccounts: poissonaccount.FromEnv(testPool, origin, origin)}
	if h.PoissonAccounts == nil {
		t.Fatal("secure deployment disabled")
	}
	member, err := h.Queries.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: parseUUID(user), WorkspaceID: parseUUID(ws)})
	if err != nil {
		t.Fatal(err)
	}
	call := func() (int, string) {
		r := newRequestAs(user, "POST", "/api/workspaces/"+ws+"/vcs/api", map[string]any{"method": "GET", "path": "user"})
		route := chi.NewRouteContext()
		route.URLParams.Add("id", ws)
		rctx := middleware.SetMemberContext(context.WithValue(r.Context(), chi.RouteCtxKey, route), ws, member)
		w := httptest.NewRecorder()
		h.CodeHostAPI(w, r.WithContext(rctx))
		return w.Code, w.Body.String()
	}
	if code, raw := call(); code != http.StatusForbidden || !strings.Contains(raw, "Settings → Connected accounts") {
		t.Fatalf("unbound member returned %d %s", code, raw)
	}
	if err := h.PoissonAccounts.SetCodeHostToken(ctx, user, vcs.NormalizeInstanceURL(gitea.URL), "gitea", "alice", bound); err != nil {
		t.Fatal(err)
	}
	if code, raw := call(); code != http.StatusOK || !strings.Contains(raw, "alice") {
		t.Fatalf("bound member returned %d %s", code, raw)
	}
}

func TestCodeHostIdentity(t *testing.T) {
	t.Cleanup(allowLoopbackVCSInstances(t))
	const origin = "https://identity.example.test"
	const bound = "fixture-member-token"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	gitea := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/user" || r.Header.Get("Authorization") != "token "+bound {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"id":1,"login":"alice"}`))
	}))
	defer gitea.Close()
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Identity", "identity-"+uuid.NewString())
	user := dbfx.User(t, "Member", "identity-member@example.test")
	peer := dbfx.User(t, "Peer", "identity-peer@example.test")
	dbfx.Member(t, ws, user, "member")
	dbfx.Member(t, ws, peer, "owner")
	dbfx.Cleanup(t, `DELETE FROM user_code_host_token WHERE user_id IN ($1,$2)`, user, peer)
	connID := dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "provider": "gitea", "instance_url": gitea.URL, "auth_mode": "personal", "access_token_encrypted": "", "webhook_secret_encrypted": "fixture", "account_login": "", "connected_by_id": peer})
	h := &Handler{Queries: testHandler.Queries, PoissonAccounts: poissonaccount.FromEnv(testPool, origin, origin)}
	if h.PoissonAccounts == nil {
		t.Fatal("secure deployment disabled")
	}
	conn, err := h.Queries.GetVCSConnectionByID(ctx, parseUUID(connID))
	if err != nil {
		t.Fatal(err)
	}
	request := func(method, path, body string) *http.Request {
		t.Helper()
		u, err := testHandler.Queries.GetUser(ctx, parseUUID(user))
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
		r := httptest.NewRequest(method, origin+path, strings.NewReader(body))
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
		return r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route))
	}
	identityPath := "/api/workspaces/" + ws + "/vcs/connections/" + connID + "/identity"
	call := func(handler http.HandlerFunc, r *http.Request, status int) string {
		t.Helper()
		w := httptest.NewRecorder()
		handler(w, r)
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("got HTTP %d, expected %d: %s", w.Code, status, w.Body.String())
		}
		if strings.Contains(w.Body.String(), bound) {
			t.Fatal("response included the token")
		}
		return w.Body.String()
	}
	if _, err := h.relayGitAuth(ctx, conn, user); !errors.Is(err, errPersonalIdentityMissing) {
		t.Fatalf("unbound member resolved %v", err)
	}
	call(h.CodeHostIdentity, request("PUT", identityPath, `{"token":"rejected"}`), 400)
	bearer := request("PUT", identityPath, `{"token":"`+bound+`"}`)
	bearer.Header.Set("Authorization", "Bearer synthetic")
	call(h.CodeHostIdentity, bearer, 403)
	noCSRF := request("PUT", identityPath, `{"token":"`+bound+`"}`)
	noCSRF.Header.Del(auth.CSRFHeaderName)
	call(h.CodeHostIdentity, noCSRF, 403)
	if got := call(h.CodeHostIdentity, request("PUT", identityPath, `{"token":"`+bound+`"}`), 200); !strings.Contains(got, `"login":"alice"`) {
		t.Fatalf("unexpected bind response %s", got)
	}
	var sealed []byte
	dbfx.QueryRow(t, `SELECT sealed_token FROM user_code_host_token WHERE user_id=$1`, user).Scan(&sealed)
	if len(sealed) == 0 || bytes.Contains(sealed, []byte(bound)) {
		t.Fatal("token not sealed")
	}
	list := call(h.ListCodeHostIdentities, request("GET", "/api/workspaces/"+ws+"/vcs/identities", ""), 200)
	if !strings.Contains(list, `"connection_id":"`+connID+`"`) || !strings.Contains(list, `"bound":true`) || !strings.Contains(list, `"login":"alice"`) {
		t.Fatalf("unexpected identities %s", list)
	}
	got, err := h.relayGitAuth(ctx, conn, user)
	if err != nil || got.Mode != "token" || got.Secret != bound || got.Username != "alice" {
		t.Fatal("bound token not used for the member", err)
	}
	if _, err := h.relayGitAuth(ctx, conn, peer); !errors.Is(err, errPersonalIdentityMissing) {
		t.Fatal("another member borrowed the binding")
	}
	dbfx.Exec(t, `UPDATE user_code_host_token SET sealed_token=$2 WHERE user_id=$1`, user, append(sealed[:len(sealed)-1:len(sealed)-1], sealed[len(sealed)-1]^1))
	if _, err := h.relayGitAuth(ctx, conn, user); err == nil {
		t.Fatal("tampered token accepted")
	}
	call(h.CodeHostIdentity, request("DELETE", identityPath, ""), 204)
	if _, _, err := h.PoissonAccounts.CodeHostToken(ctx, user, vcs.NormalizeInstanceURL(gitea.URL)); !errors.Is(err, poissonaccount.ErrNotConfigured) {
		t.Fatal("binding not removed")
	}
}

// A personal-mode code host whose member bound no token is reported on the
// claim, so the agent learns before it commits that its writes will be refused.
func TestPersonalTokenMissing(t *testing.T) {
	const origin = "https://identity.example.test"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Missing token", "missing-token-"+uuid.NewString())
	user := dbfx.User(t, "Member", "missing-token-member@example.test")
	dbfx.Member(t, ws, user, "member")
	dbfx.Cleanup(t, `DELETE FROM user_code_host_token WHERE user_id = $1`, user)
	dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "provider": "gitea", "instance_url": "https://gitea.example.test", "auth_mode": "personal", "access_token_encrypted": "", "webhook_secret_encrypted": "fixture", "account_login": ""})
	h := &Handler{Queries: testHandler.Queries, PoissonAccounts: poissonaccount.FromEnv(testPool, origin, origin)}
	if h.PoissonAccounts == nil {
		t.Fatal("secure deployment disabled")
	}
	conns, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, parseUUID(ws))
	if err != nil {
		t.Fatal(err)
	}
	repos := []RepoData{
		{URL: "https://gitea.example.test/team/repo.git"},
		{URL: "https://unrelated.example.test/team/repo.git"},
	}
	if got := h.personalTokenMissing(ctx, conns, repos, user); len(got) != 1 || got[0] != "https://gitea.example.test" {
		t.Fatalf("unbound member reported %v", got)
	}
	if err := h.PoissonAccounts.SetCodeHostToken(ctx, user, "https://gitea.example.test", "gitea", "alice", "fixture-member-token"); err != nil {
		t.Fatal(err)
	}
	if got := h.personalTokenMissing(ctx, conns, repos, user); len(got) != 0 {
		t.Fatalf("bound member still reported %v", got)
	}
}
