package handler

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
)

func TestPersonalPoissonAccount(t *testing.T) {
	const origin = "https://settings.example.test"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	h := &Handler{PoissonAccounts: poissonaccount.FromEnv(testPool, origin, origin)}
	if h.PoissonAccounts == nil {
		t.Fatal("secure deployment disabled")
	}
	h.cfg.TrustedProxies = []netip.Prefix{netip.MustParsePrefix("192.0.2.0/24")}
	ctx := context.Background()
	second := dbfx.User(t, "Second member", "poisson-peer@example.test")
	otherWS := dbfx.Workspace(t, "Other workspace", "poisson-other")
	dbfx.Member(t, testWorkspaceID, second, "member")
	dbfx.Member(t, otherWS, testUserID, "member")
	dbfx.Cleanup(t, `DELETE FROM user_poisson_account WHERE user_id IN ($1,$2)`, testUserID, second)
	request := func(id, workspace, method, body string, verified bool) *http.Request {
		t.Helper()
		user, err := testHandler.Queries.GetUser(ctx, parseUUID(id))
		if err != nil {
			t.Fatal(err)
		}
		token, err := h.issueJWT(user, verified)
		if err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		if err := auth.SetAuthCookies(w, token); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(method, origin+"/api/me/poisson-account", strings.NewReader(body))
		r.Header.Set("X-User-ID", id)
		r.Header.Set("X-Workspace-ID", workspace)
		for _, cookie := range w.Result().Cookies() {
			r.AddCookie(cookie)
			if cookie.Name == auth.SessionCSRFCookieName {
				r.Header.Set(auth.CSRFHeaderName, cookie.Value)
			}
		}
		return r
	}
	call := func(r *http.Request, status int) string {
		t.Helper()
		w := httptest.NewRecorder()
		h.PersonalPoissonAccount(w, r)
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("got HTTP %d, expected %d", w.Code, status)
		}
		return strings.TrimSpace(w.Body.String())
	}
	expectGet := func(id, username, password string) {
		t.Helper()
		u, p, err := h.PoissonAccounts.Get(ctx, id)
		if err != nil || u != username || p != password {
			t.Fatal("dispatcher resolved incorrect personal credential")
		}
	}
	const firstBody = `{"username":"poisson-one","password":"synthetic-first"}`
	if got := call(request(testUserID, testWorkspaceID, "GET", "", true), 200); got != `{"configured":false}` {
		t.Fatal("unexpected initial status")
	}
	if got := call(request(testUserID, testWorkspaceID, "PUT", firstBody, true), 204); got != "" {
		t.Fatal("write returned a body")
	}
	if got := call(request(testUserID, otherWS, "GET", "", true), 200); got != `{"configured":true,"username":"poisson-one"}` {
		t.Fatal("status not shared across workspaces or exposed account details")
	}
	if strings.Contains(call(request(testUserID, otherWS, "GET", "", true), 200), "synthetic-first") {
		t.Fatal("account status exposed the password")
	}
	if got := call(request(second, testWorkspaceID, "GET", "", true), 200); got != `{"configured":false}` {
		t.Fatal("another workspace member acquired account status")
	}
	call(request(second, testWorkspaceID, "PUT", `{"username":"poisson-two","password":"synthetic-second"}`, true), 204)
	expectGet(testUserID, "poisson-one", "synthetic-first")
	expectGet(second, "poisson-two", "synthetic-second")
	var sealed []byte
	dbfx.QueryRow(t, `SELECT sealed_account FROM user_poisson_account WHERE user_id=$1`, testUserID).Scan(&sealed)
	if bytes.Contains(sealed, []byte("poisson-one")) || bytes.Contains(sealed, []byte("synthetic-first")) {
		t.Fatal("stored plaintext")
	}
	call(request(testUserID, otherWS, "PUT", `{"username":"replaced","password":"synthetic-new"}`, true), 204)
	expectGet(testUserID, "replaced", "synthetic-new")
	expectGet(second, "poisson-two", "synthetic-second")
	dbfx.Exec(t, `UPDATE user_poisson_account SET sealed_account=$2 WHERE user_id=$1`, second, sealed)
	if _, _, err := h.PoissonAccounts.Get(ctx, second); !errors.Is(err, poissonaccount.ErrUnavailable) {
		t.Fatal("credential transplant accepted")
	}
	r := request(testUserID, otherWS, "DELETE", "", true)
	r.Header.Del(auth.CSRFHeaderName)
	call(r, 403)
	r = request(testUserID, otherWS, "GET", "", true)
	r.Header.Set("Authorization", "Bearer synthetic")
	call(r, 403)
	call(request(testUserID, otherWS, "GET", "", false), 403)
	r = request(testUserID, otherWS, "GET", "", true)
	r.Header.Set("X-User-ID", second)
	call(r, 403)
	r = request(testUserID, otherWS, "GET", "", true)
	r.TLS = nil
	r.Header.Set("X-Forwarded-Proto", "https")
	r.RemoteAddr = "198.51.100.1:443"
	call(r, 503)
	r.RemoteAddr = "192.0.2.12:443"
	call(r, 200)
	r.Header.Add("X-Forwarded-Proto", "http")
	call(r, 503)
	if got := call(request(testUserID, otherWS, "PUT", `{"username":"test","synthetic-secret":true}`, true), 400); strings.Contains(got, "synthetic-secret") {
		t.Fatal("invalid input echoed")
	}
	call(request(testUserID, otherWS, "DELETE", "", true), 204)
	call(request(testUserID, testWorkspaceID, "DELETE", "", true), 204)
	if _, _, err := h.PoissonAccounts.Get(ctx, testUserID); !errors.Is(err, poissonaccount.ErrNotConfigured) {
		t.Fatal("revoked account still available")
	}
}
