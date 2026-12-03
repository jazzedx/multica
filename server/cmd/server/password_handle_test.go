//go:build poisson_integration

package main

import (
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestPasswordHandleFirstLogin(t *testing.T) {
	t.Setenv("MULTICA_AUTH_MODE", "password")
	t.Setenv("ALLOW_SIGNUP", "false")
	t.Setenv("APP_ENV", "production")
	t.Setenv("JWT_SECRET", poissonKey())
	t.Setenv("RATE_LIMIT_AUTH", "100")
	t.Setenv("RATE_LIMIT_AUTH_VERIFY", "100")
	for _, k := range []string{"MULTICA_ALLOW_NEW_HANDLES", "MULTICA_DEV_VERIFICATION_CODE", "ALLOWED_EMAILS", "ALLOWED_EMAIL_DOMAINS", "ACCESS_ALLOWED_EMAILS", "SMTP_HOST", "RESEND_API_KEY"} {
		t.Setenv(k, "")
	}
	pool := testutil.IsolatedDB(t, os.Getenv("POISSON_TEST_DATABASE_URL"))
	var router http.Handler
	site := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { router.ServeHTTP(w, r) }))
	defer site.Close()
	plain := httptest.NewServer(site.Config.Handler)
	defer plain.Close()
	httpOrigin := strings.Replace(plain.URL, "127.0.0.1", "localhost", 1)
	t.Setenv("FRONTEND_ORIGIN", site.URL)
	t.Setenv("MULTICA_PUBLIC_URL", site.URL)
	t.Setenv("MULTICA_APP_URL", site.URL)
	t.Setenv("MULTICA_HTTP_PASSWORD_ORIGIN", httpOrigin)
	t.Setenv("MULTICA_ALLOW_HTTP_PASSWORD_LOGIN", "true")
	t.Setenv("CORS_ALLOWED_ORIGINS", site.URL+","+httpOrigin)
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", poissonKey())
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	hub := realtime.NewHub()
	go hub.Run()
	router, _ = NewRouterWithOptions(pool, hub, events.New(), analytics.NoopClient{}, nil, RouterOptions{})
	jar, _ := cookiejar.New(nil)
	browser := poissonClient{&http.Client{Transport: site.Client().Transport, Jar: jar}, site.URL}
	type result struct {
		Change bool   `json:"must_change_password"`
		Temp   string `json:"temporary_password"`
	}
	start := func(identifier string, status int) result {
		t.Helper()
		var resp result
		browser.request(t, "POST", "/auth/password/start", "", "", map[string]string{"identifier": identifier}, status, &resp)
		if (status == 201) != (resp.Change && len(resp.Temp) >= 32) || status == 200 && resp.Temp != "" {
			t.Fatal("unexpected first-login response")
		}
		return resp
	}
	capability := func(want bool) {
		t.Helper()
		var cfg struct {
			FirstLogin bool `json:"password_first_login"`
		}
		browser.request(t, "GET", "/api/config", "", "", nil, 200, &cfg)
		if cfg.FirstLogin != want {
			t.Fatalf("first-login capability = %v, want %v", cfg.FirstLogin, want)
		}
	}
	capability(false)
	const handle = "new.person"
	start(handle, 200)
	t.Setenv("MULTICA_ALLOW_NEW_HANDLES", "true")
	capability(true)
	for _, key := range []string{"ALLOWED_EMAILS", "ALLOWED_EMAIL_DOMAINS", "ACCESS_ALLOWED_EMAILS"} {
		value := "member@example.test"
		if key == "ALLOWED_EMAIL_DOMAINS" {
			value = "example.test"
		}
		t.Setenv(key, value)
		if key == "ACCESS_ALLOWED_EMAILS" {
			list, err := auth.ParseAccessAllowlist(value, nil)
			if err != nil {
				t.Fatal(err)
			}
			auth.SetAccessAllowlist(list)
			t.Cleanup(func() { auth.SetAccessAllowlist(nil) })
		}
		router, _ = NewRouterWithOptions(pool, hub, events.New(), analytics.NoopClient{}, nil, RouterOptions{})
		capability(false)
		start(handle, 200)
		t.Setenv(key, "")
		auth.SetAccessAllowlist(nil)
	}
	router, _ = NewRouterWithOptions(pool, hub, events.New(), analytics.NoopClient{}, nil, RouterOptions{})
	capability(true)
	f := testutil.New(pool, "", "")
	owner := f.User(t, "Existing", "existing@example.test")
	f.User(t, "Existing II", "existing@elsewhere.test")
	ws := f.Workspace(t, "Existing workspace", "existing-workspace")
	f.Member(t, ws, owner, "owner")
	f.Exec(t, `INSERT INTO workspace_invitation (workspace_id,inviter_id,invitee_email,role) VALUES ($1,$2,$3,'member')`, ws, owner, handle+"@example.test")
	start("EXISTING", 200)
	start("existing@example.test", 200)
	start(handle+"@example.test", 200)
	temp := start(handle, 201).Temp
	start("NEW.PERSON", 200)
	browser.request(t, "GET", "/api/me", "", "", nil, 401, nil)
	browser.request(t, "POST", "/auth/password/login", "", "", map[string]string{"identifier": handle, "password": temp}, 200, nil)
	browser.request(t, "GET", "/api/me", "", "", nil, 401, nil)
	f.Exec(t, `UPDATE password_handle SET expires_at = now() WHERE handle = $1`, handle)
	next := start(handle, 201).Temp
	if next == temp {
		t.Fatal("expired temporary password reused")
	}
	rotate := map[string]string{"identifier": "NEW.PERSON", "current_password": temp, "new_password": poissonKey()}
	browser.request(t, "POST", "/auth/password/first-change", "", "", rotate, 401, nil)
	rotate["current_password"] = next
	var logged struct{ User struct{ ID, Email string } }
	browser.request(t, "POST", "/auth/password/first-change", "", "", rotate, 200, &logged)
	if logged.User.ID == "" || !strings.HasSuffix(logged.User.Email, "@handles.multica.invalid") {
		t.Fatal("missing fresh handle identity")
	}
	browser.request(t, "POST", "/auth/password/first-change", "", "", rotate, 401, nil)
	start(handle, 200)
	var rows []map[string]any
	browser.request(t, "GET", "/api/workspaces", "", "", nil, 200, &rows)
	if len(rows) != 0 {
		t.Fatal("inherited workspaces")
	}
	browser.request(t, "GET", "/api/invitations", "", "", nil, 200, &rows)
	if len(rows) != 0 {
		t.Fatal("inherited real email invitation")
	}
	var bogusInvite string
	if err := pool.QueryRow(t.Context(), `INSERT INTO workspace_invitation (workspace_id,inviter_id,invitee_email,role) VALUES ($1,$2,$3,'member') RETURNING id::text`, ws, owner, logged.User.Email).Scan(&bogusInvite); err != nil {
		t.Fatal(err)
	}
	browser.request(t, "GET", "/api/invitations", "", "", nil, 200, &rows)
	if len(rows) != 0 {
		t.Fatal("placeholder email matched a pending invitation")
	}
	browser.request(t, "POST", "/api/invitations/"+bogusInvite+"/accept", "", "", nil, 403, nil)
	var own struct{ ID string }
	browser.request(t, "POST", "/api/workspaces", "", "", map[string]string{"name": "My workspace", "slug": "my-handle-workspace"}, 201, &own)
	if own.ID == "" {
		t.Fatal("missing new workspace")
	}
	browser.request(t, "POST", "/api/workspaces/"+own.ID+"/members", own.ID, "", map[string]string{"email": logged.User.Email, "role": "member"}, 400, nil)
	browser.request(t, "POST", "/auth/password/login", "", "", map[string]string{"identifier": handle, "password": next}, 401, nil)
	browser.request(t, "POST", "/auth/password/login", "", "", map[string]string{"identifier": handle, "password": rotate["new_password"]}, 200, nil)

	for _, tc := range []struct {
		name, origin   string
		secure         bool
		settingsStatus int
	}{{"HTTPS", site.URL, true, 200}, {"HTTP", httpOrigin, false, 503}} {
		t.Run(tc.name, func(t *testing.T) {
			base, _ := cookiejar.New(nil)
			member := poissonClient{&http.Client{Transport: site.Client().Transport, Jar: base}, tc.origin}
			id := "fresh-" + tc.name
			path := "/auth/password/"
			var pending result
			startCookies := member.request(t, "POST", path+"start", "", "", map[string]string{"identifier": id}, 201, &pending)
			if !pending.Change || pending.Temp == "" {
				t.Fatal("missing temporary password")
			}
			temporaryCookies := member.request(t, "POST", path+"login", "", "", map[string]string{"identifier": id, "password": pending.Temp}, 200, nil)
			member.request(t, "GET", "/api/me", "", "", nil, 401, nil)
			if len(startCookies)+len(temporaryCookies) != 0 {
				t.Fatal("issued cookies before password rotation")
			}
			fresh := poissonKey()
			cookies := member.request(t, "POST", path+"first-change", "", "", map[string]string{"identifier": id, "current_password": pending.Temp, "new_password": fresh}, 200, nil)
			checkPasswordCookies(t, cookies, tc.secure)
			member.request(t, "GET", "/api/me", "", "", nil, 200, nil)
			member.request(t, "GET", "/api/me/poisson-account", "", "", nil, tc.settingsStatus, nil)
			if !tc.secure {
				member.request(t, "PUT", "/api/me/poisson-account", "", "", map[string]string{"username": "synthetic", "password": poissonKey()}, 503, nil)
			}
			member.request(t, "POST", path+"login", "", "", map[string]string{"identifier": id, "password": pending.Temp}, 401, nil)
			member.request(t, "POST", path+"login", "", "", map[string]string{"identifier": id, "password": fresh}, 200, nil)
		})
	}
}
