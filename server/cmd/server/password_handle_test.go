//go:build poisson_integration

package main

import (
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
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
		Change bool                        `json:"must_change_password"`
		Temp   string                      `json:"temporary_password"`
		User   *struct{ ID, Email string } `json:"user"`
	}
	start := func(identifier string, status int) result {
		t.Helper()
		var resp result
		cookies := browser.request(t, "POST", "/auth/password/start", "", "", map[string]string{"identifier": identifier}, status, &resp)
		if status == 201 {
			if !resp.Change || len(resp.Temp) < 32 || resp.User == nil || resp.User.ID == "" {
				t.Fatal("missing new handle session")
			}
			checkPasswordCookies(t, cookies, true)
		} else if resp.Change || resp.Temp != "" || resp.User != nil || len(cookies) != 0 {
			t.Fatal("existing or restricted identifier received credentials")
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
	const freshEmail = "new.mailbox@example.test"
	created := start(freshEmail, 201)
	if created.User.Email != freshEmail {
		t.Fatal("new email did not open its own account")
	}
	// Two clients arriving as a legacy reservation expires can both attempt signup.
	f.Exec(t, `INSERT INTO password_handle (handle, temporary_digest, expires_at) VALUES ('contested',$1,now() - interval '1 minute')`, auth.ActivationDigest(poissonKey()))
	var attempts [2]*httptest.ResponseRecorder
	var clients sync.WaitGroup
	for i := range attempts {
		clients.Go(func() {
			req := httptest.NewRequest(http.MethodPost, site.URL+"/auth/password/start", strings.NewReader(`{"identifier":"CONTESTED"}`))
			req.Header.Set("Origin", site.URL)
			req.Header.Set("Content-Type", "application/json")
			attempts[i] = httptest.NewRecorder()
			router.ServeHTTP(attempts[i], req)
		})
	}
	clients.Wait()
	winners := 0
	for _, attempt := range attempts {
		var response result
		if err := json.Unmarshal(attempt.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		switch attempt.Code {
		case http.StatusCreated:
			winners++
			if response.User == nil || response.Temp == "" || !response.Change {
				t.Fatal("missing winning credentials")
			}
			checkPasswordCookies(t, attempt.Result().Cookies(), true)
			// Installed clients still exchange this verified initial password at first-change.
			change := map[string]string{"identifier": "contested", "current_password": response.Temp, "new_password": "x"}
			browser.request(t, "POST", "/auth/password/first-change", "", "", change, 200, nil)
			browser.request(t, "POST", "/auth/password/first-change", "", "", change, 401, nil)
		case http.StatusOK:
			if response.Temp != "" || response.User != nil || len(attempt.Result().Cookies()) != 0 {
				t.Fatal("second signup received credentials")
			}
		default:
			t.Fatalf("concurrent signup returned %d", attempt.Code)
		}
	}
	if winners != 1 {
		t.Fatalf("concurrent signups created %d accounts", winners)
	}
	logged := start(handle, 201)
	start("NEW.PERSON", 200)
	var me struct{ ID string }
	browser.request(t, "GET", "/api/me", "", "", nil, 200, &me)
	if me.ID != logged.User.ID || !strings.HasSuffix(logged.User.Email, "@handles.multica.invalid") {
		t.Fatal("session does not belong to the new handle")
	}
	var returning result
	browser.request(t, "POST", "/auth/password/login", "", "", map[string]string{"identifier": handle, "password": logged.Temp}, 200, &returning)
	if !returning.Change || returning.Temp != "" || returning.User == nil || returning.User.ID != me.ID {
		t.Fatal("initial password login must prompt for rotation without redisclosing the secret")
	}
	legacy := "pending-handle"
	oldSecret := poissonKey()
	f.Exec(t, `INSERT INTO password_handle (handle, temporary_digest, expires_at) VALUES ($1,$2,now() + interval '1 minute')`, legacy, auth.ActivationDigest(oldSecret))
	start(legacy, 200)
	legacyJar, _ := cookiejar.New(nil)
	legacyClient := poissonClient{&http.Client{Transport: site.Client().Transport, Jar: legacyJar}, site.URL}
	rotate := map[string]string{"identifier": legacy, "current_password": poissonKey(), "new_password": "x"}
	legacyClient.request(t, "POST", "/auth/password/first-change", "", "", rotate, 401, nil)
	rotate["current_password"] = oldSecret
	legacyClient.request(t, "POST", "/auth/password/first-change", "", "", rotate, 200, nil)
	legacyClient.request(t, "POST", "/auth/password/first-change", "", "", rotate, 401, nil)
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
			if !pending.Change || pending.Temp == "" || pending.User == nil {
				t.Fatal("missing temporary password")
			}
			checkPasswordCookies(t, startCookies, tc.secure)
			member.request(t, "GET", "/api/me", "", "", nil, 200, nil)
			member.request(t, "GET", "/api/me/poisson-account", "", "", nil, tc.settingsStatus, nil)
			if !tc.secure {
				member.request(t, "PUT", "/api/me/poisson-account", "", "", map[string]string{"username": "synthetic", "password": poissonKey()}, 503, nil)
			}
			fresh := "x"
			if tc.secure {
				fresh = strings.Repeat("界", 1025)
			}
			change := map[string]string{"current_password": pending.Temp, "new_password": ""}
			member.request(t, "POST", "/api/me/password", "", "", change, 400, nil)
			change["new_password"] = strings.Repeat("x", 16<<10)
			member.request(t, "POST", "/api/me/password", "", "", change, 400, nil)
			change["new_password"] = fresh
			member.request(t, "POST", "/api/me/password", "", "", change, 204, nil)
			member.request(t, "GET", "/api/me", "", "", nil, 401, nil)
			member.request(t, "POST", path+"login", "", "", map[string]string{"identifier": id, "password": pending.Temp}, 401, nil)
			var changed result
			member.request(t, "POST", path+"login", "", "", map[string]string{"identifier": id, "password": fresh}, 200, &changed)
			if changed.Change || changed.Temp != "" || changed.User == nil || changed.User.ID != pending.User.ID {
				t.Fatal("unexpected identity or rotation prompt after password change")
			}
		})
	}
}
