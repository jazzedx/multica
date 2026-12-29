package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type siteAdapterStub func(adapter, method, tool string) (reply string, issued string, err error)

// newSiteAppsFixture serves the native apps with a stubbed adapter bundle.
func newSiteAppsFixture(t *testing.T, stub siteAdapterStub) *appsFixture {
	t.Helper()
	box, err := secretbox.New(bytes.Repeat([]byte{7}, secretbox.KeySize))
	if err != nil {
		t.Fatal(err)
	}
	f := newAppsFixture(t, func(cfg *connectedapps.Config) {
		cfg.SecretBox, cfg.DB = box, testPool
		cfg.RelaySessions = relay.NewSessions(testPool)
		cfg.SiteAdapterRunner = func(_ context.Context, adapter, _, _, _, _ string, rpc json.RawMessage) (json.RawMessage, string, error) {
			var req struct {
				Method string `json:"method"`
				Params struct {
					Name string `json:"name"`
				} `json:"params"`
			}
			if err := json.Unmarshal(rpc, &req); err != nil {
				return nil, "", err
			}
			reply, issued, err := stub(adapter, req.Method, req.Params.Name)
			return json.RawMessage(reply), issued, err
		}
	})
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM site_app_connection WHERE workspace_id = $1`, testWorkspaceID)
	})
	return f
}

func (f *appsFixture) connectSite(t *testing.T, slug string, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	f.h.ConnectSiteApp(w, withURLParam(appsReqAs(t, testUserID, http.MethodPost, "/api/apps/site/"+slug+"/connect", body), "slug", slug))
	return w
}

// A failed connect names what to correct by code. Whatever the adapter, the
// relay or the database said never reaches the browser, even when it happens
// to read like one of the validation messages.
func TestSiteAppConnectErrorsAreTyped(t *testing.T) {
	const secret = "pq: password is required for site address db.internal"
	replies := map[string]struct {
		reply string
		err   error
	}{
		"ones":       {reply: `{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"ONES requires a CAPTCHA for this sign-in. Connect your personal ONES MCP token in the tool list."}]}}`},
		"confluence": {reply: `{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"` + secret + `"}]}}`},
		"sonarqube":  {reply: `{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"` + secret + `"}}`},
		"nexus":      {err: errors.New(secret)},
	}
	f := newSiteAppsFixture(t, func(adapter, _, _ string) (string, string, error) {
		r := replies[adapter]
		return r.reply, "", r.err
	})
	offline := dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": testutil.Raw("gen_random_uuid()"), "workspace_id": testWorkspaceID, "name": "site-app-offline", "credential_hash": "site-app-offline"})
	t.Cleanup(func() { dbfx.Exec(t, `DELETE FROM workspace_relay WHERE id = $1`, offline) })

	body := func(over map[string]any) map[string]any {
		out := map[string]any{"username": "alice", "password": "pw"}
		for k, v := range over {
			out[k] = v
		}
		return out
	}
	for _, tc := range []struct {
		name, slug string
		body       map[string]any
		status     int
		code       string
	}{
		{"other host", "ones", body(map[string]any{"site_url": "https://evil.example.com"}), 400, "site_address_invalid"},
		{"plain http", "ones", body(map[string]any{"site_url": "http://ones.poissonsoft.com"}), 400, "site_address_invalid"},
		{"no username", "ones", body(map[string]any{"username": " "}), 400, "username_invalid"},
		{"no password", "ones", body(map[string]any{"password": ""}), 400, "password_invalid"},
		{"relay not chosen", "ones", body(map[string]any{"use_relay": true}), 400, "relay_required"},
		{"unknown relay", "ones", body(map[string]any{"use_relay": true, "relay_id": "11111111-1111-4111-8111-111111111111"}), 400, "relay_unavailable"},
		{"offline relay", "ones", body(map[string]any{"use_relay": true, "relay_id": offline}), 502, "relay_offline"},
		{"adapter result error", "confluence", body(nil), 502, "connect_failed"},
		{"adapter rpc error", "sonarqube", body(nil), 502, "connect_failed"},
		{"adapter crash", "nexus", body(nil), 502, "connect_failed"},
		{"ones verification", "ones", body(nil), 400, "ones_captcha_required"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := f.connectSite(t, tc.slug, tc.body)
			var got struct {
				Error string `json:"error"`
				Code  string `json:"code"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if w.Code != tc.status || got.Code != tc.code || got.Error == "" {
				t.Errorf("got %d %+v, want %d %s", w.Code, got, tc.status, tc.code)
			}
			if strings.Contains(w.Body.String(), "db.internal") {
				t.Errorf("upstream text leaked: %s", w.Body.String())
			}
		})
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"`+offline+`":[]}`)
	if w := f.connectSite(t, "ones", body(map[string]any{"use_relay": true, "relay_id": offline})); w.Code != 403 || !strings.Contains(w.Body.String(), `"relay_not_allowed"`) {
		t.Errorf("opted-out relay: %d %s", w.Code, w.Body.String())
	}
}

// The sign-in takes a while. A person who is removed or becomes a guest in the
// meantime must not get the account, and its sealed password, saved after the
// revocation has deleted their accounts.
func TestSiteAppConnectAfterMembershipEnds(t *testing.T) {
	var during func()
	f := newSiteAppsFixture(t, func(_, _, _ string) (string, string, error) {
		if during != nil {
			during()
		}
		return `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{}"}]}}`, "", nil
	})
	connect := func(user string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		req := appsReqAs(t, user, http.MethodPost, "/api/apps/site/sonarqube/connect", map[string]any{"username": "alice", "password": "pw"})
		f.h.ConnectSiteApp(w, withURLParam(req, "slug", "sonarqube"))
		return w
	}
	saved := func(user string) (n int) {
		t.Helper()
		dbfx.QueryRow(t, `SELECT count(*) FROM site_app_connection WHERE owner_id = $1 AND workspace_id = $2`, user, testWorkspaceID).Scan(&n)
		return n
	}
	lookup := func(user string) db.Member {
		t.Helper()
		m, err := f.h.Queries.GetMemberByUserAndWorkspace(t.Context(), db.GetMemberByUserAndWorkspaceParams{UserID: parseUUID(user), WorkspaceID: parseUUID(testWorkspaceID)})
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	remove := func(user string) {
		t.Helper()
		m := lookup(user)
		if _, err := f.h.revokeAndRemoveMember(t.Context(), m.WorkspaceID, m.UserID, m.ID, parseUUID(testUserID)); err != nil {
			t.Fatal(err)
		}
	}

	for name, change := range map[string]func(t *testing.T, user string){
		"removed": func(_ *testing.T, user string) { remove(user) },
		"now a guest": func(t *testing.T, user string) {
			dbfx.Exec(t, `UPDATE member SET role = 'guest' WHERE user_id = $1 AND workspace_id = $2`, user, testWorkspaceID)
		},
		// The save waits for a revocation that has not committed yet.
		"removal in progress": func(t *testing.T, user string) {
			tx, err := testPool.Begin(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			var pid int
			if err := tx.QueryRow(t.Context(), `SELECT pg_backend_pid()`).Scan(&pid); err != nil {
				t.Fatal(err)
			}
			for _, sql := range []string{
				`SELECT 1 FROM member WHERE user_id = $1 AND workspace_id = $2 FOR UPDATE`,
				`DELETE FROM site_app_connection WHERE owner_id = $1 AND workspace_id = $2`,
				`DELETE FROM member WHERE user_id = $1 AND workspace_id = $2`,
			} {
				if _, err := tx.Exec(t.Context(), sql, user, testWorkspaceID); err != nil {
					t.Fatal(err)
				}
			}
			done := make(chan error, 1)
			t.Cleanup(func() {
				if err := <-done; err != nil {
					t.Error(err)
				}
			})
			// Commit once the save waits for the member row, or has gone past it.
			go func() {
				for {
					var ready bool
					if err := testPool.QueryRow(t.Context(), `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid)))
						OR EXISTS (SELECT 1 FROM site_app_connection WHERE owner_id = $2)`, pid, user).Scan(&ready); err != nil || ready {
						done <- errors.Join(err, tx.Commit(context.Background()))
						return
					}
					time.Sleep(5 * time.Millisecond)
				}
			}()
		},
	} {
		t.Run(name, func(t *testing.T) {
			user := seedMemberInWorkspace(t, testWorkspaceID, "member")
			during = nil
			if w := connect(user); w.Code != http.StatusOK || saved(user) != 1 {
				t.Fatalf("connect as a member: %d %s, %d saved", w.Code, w.Body.String(), saved(user))
			}
			dbfx.Exec(t, `DELETE FROM site_app_connection WHERE owner_id = $1`, user)

			during = func() { change(t, user) }
			w := connect(user)
			if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), `"membership_required"`) {
				t.Errorf("connect: %d %s, want 403 membership_required", w.Code, w.Body.String())
			}
			if n := saved(user); n != 0 {
				t.Errorf("%d accounts saved, want none", n)
			}
		})
	}
}

func (f *appsFixture) attachSiteApp(t *testing.T, slug string) {
	t.Helper()
	if w := f.connectSite(t, slug, map[string]any{"username": "alice", "password": "pw"}); w.Code != http.StatusOK {
		t.Fatalf("connect %s: %d %s", slug, w.Code, w.Body.String())
	}
	if w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": slug, "account_scope": "personal", "level": "write"}}); w.Code != http.StatusOK {
		t.Fatalf("attach %s: %d %s", slug, w.Code, w.Body.String())
	}
}

// A call that is issued a token may only save it on the account it signed in
// with: not on one disconnected or connected again while the call ran.
func TestSiteAppCallSavesIssuedTokenOnlyOnItsOwnConnection(t *testing.T) {
	var during func()
	f := newSiteAppsFixture(t, func(_, method, tool string) (string, string, error) {
		switch {
		case method == "tools/list":
			return `{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"get_quality_gate"}]}}`, "", nil
		case tool == "get_quality_gate":
			if during != nil {
				during()
			}
			return `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{}"}]}}`, "issued-during-call", nil
		}
		return `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{}"}]}}`, "", nil
	})
	for _, tc := range []struct {
		name  string
		sql   string
		saved bool
	}{
		{"unchanged", `SELECT $1::uuid`, true},
		{"disconnected", `UPDATE site_app_connection SET status = 'revoked', auth_version = auth_version + 1 WHERE owner_id = $1`, false},
		{"expired", `UPDATE site_app_connection SET status = 'expired' WHERE owner_id = $1`, false},
		{"connected again", `UPDATE site_app_connection SET auth_version = auth_version + 1 WHERE owner_id = $1`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.attachSiteApp(t, "sonarqube")
			during = func() { dbfx.Exec(t, tc.sql, testUserID) }
			if _, text, isError := f.gateway(t, f.token(t), "apps_run_tool", map[string]any{"tool": "SONARQUBE_GET_QUALITY_GATE", "arguments": map[string]any{}}); isError {
				t.Fatalf("call failed: %s", text)
			}
			var saved bool
			dbfx.QueryRow(t, `SELECT access_token IS NOT NULL FROM site_app_connection WHERE owner_id = $1 AND app_slug = 'sonarqube'`, testUserID).Scan(&saved)
			if saved != tc.saved {
				t.Errorf("token saved = %v, want %v", saved, tc.saved)
			}
		})
	}
}

// A search that cuts its results says so and how many tools matched.
func TestAppSearchReportsTotalAndTruncated(t *testing.T) {
	var tools []map[string]any
	for i := range 41 {
		tools = append(tools, map[string]any{"name": fmt.Sprintf("get_thing_%02d", i)})
	}
	tools = append(tools, map[string]any{"name": "list_rules"})
	list, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "result": map[string]any{"tools": tools}})
	f := newSiteAppsFixture(t, func(_, method, _ string) (string, string, error) {
		if method == "tools/list" {
			return string(list), "", nil
		}
		return `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{}"}]}}`, "", nil
	})
	f.attachSiteApp(t, "sonarqube")
	for _, tc := range []struct {
		query         string
		total, listed int
		truncated     bool
	}{{"", 42, 40, true}, {"thing", 41, 40, true}, {"rules", 1, 1, false}} {
		_, text, isError := f.gateway(t, f.token(t), "apps_search_tools", map[string]any{"app": "sonarqube", "query": tc.query})
		var got struct {
			Total     *int  `json:"total"`
			Truncated *bool `json:"truncated"`
			Tools     []any `json:"tools"`
		}
		if err := json.Unmarshal([]byte(text), &got); err != nil || isError || got.Total == nil || got.Truncated == nil {
			t.Fatalf("search %q: %s", tc.query, text)
		}
		if *got.Total != tc.total || *got.Truncated != tc.truncated || len(got.Tools) != tc.listed {
			t.Errorf("search %q = total %d, truncated %v, %d listed; want %+v", tc.query, *got.Total, *got.Truncated, len(got.Tools), tc)
		}
	}
}

// A member who saved a personal domain account can connect a site app without
// typing the account and password again. The info response only names the
// account; the password stays on the server.
func TestSiteAppConnectUsesSavedPersonalAccount(t *testing.T) {
	const origin = "https://settings.example.test"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	box, err := secretbox.New(bytes.Repeat([]byte{7}, secretbox.KeySize))
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	type authCall struct{ username, secret string }
	var calls []authCall
	f := newAppsFixture(t, func(cfg *connectedapps.Config) {
		cfg.SecretBox, cfg.DB = box, testPool
		cfg.RelaySessions = relay.NewSessions(testPool)
		cfg.SiteAdapterRunner = func(_ context.Context, _, username, secret, _, _ string, _ json.RawMessage) (json.RawMessage, string, error) {
			mu.Lock()
			calls = append(calls, authCall{username, secret})
			mu.Unlock()
			return json.RawMessage(`{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{}"}]}}`), "", nil
		}
	})
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM site_app_connection WHERE workspace_id = $1`, testWorkspaceID)
		testPool.Exec(context.Background(), `DELETE FROM user_poisson_account WHERE user_id = $1`, testUserID)
	})
	f.h.PoissonAccounts = poissonaccount.FromEnv(testPool, origin, origin)
	if f.h.PoissonAccounts == nil {
		t.Fatal("personal account store disabled")
	}
	if err := f.h.PoissonAccounts.Set(t.Context(), testUserID, "domain-user", "domain-pw"); err != nil {
		t.Fatal(err)
	}

	infoReq := appsReqAs(t, testUserID, http.MethodGet, "/api/apps/site/confluence/info", nil)
	info := httptest.NewRecorder()
	f.h.GetSiteAppInfo(info, withURLParam(infoReq, "slug", "confluence"))
	if info.Code != http.StatusOK {
		t.Fatalf("info: %d %s", info.Code, info.Body.String())
	}
	if strings.Contains(info.Body.String(), "domain-pw") {
		t.Fatal("info exposed the saved password")
	}
	var payload struct {
		PersonalAccount struct {
			Configured bool   `json:"configured"`
			Username   string `json:"username"`
		} `json:"personal_account"`
	}
	if err := json.Unmarshal(info.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !payload.PersonalAccount.Configured || payload.PersonalAccount.Username != "domain-user" {
		t.Fatalf("personal account not reported: %s", info.Body.String())
	}

	w := f.connectSite(t, "confluence", map[string]any{"use_personal_account": true})
	if w.Code != http.StatusOK {
		t.Fatalf("connect: %d %s", w.Code, w.Body.String())
	}
	mu.Lock()
	if len(calls) == 0 || calls[0].username != "domain-user" || calls[0].secret != "domain-pw" {
		t.Fatalf("adapter received %+v, want the saved account", calls)
	}
	mu.Unlock()
	var savedUser string
	dbfx.QueryRow(t, `SELECT username FROM site_app_connection WHERE owner_id = $1 AND app_slug = 'confluence' AND status = 'active'`, testUserID).Scan(&savedUser)
	if savedUser != "domain-user" {
		t.Fatalf("saved username %q, want domain-user", savedUser)
	}

	// Some directory apps require a short login. The saved account
	// must still work unchanged for apps that expect the full address.
	_, domain, ok := strings.Cut(connectedapps.SiteAppDefaultSite("confluence"), "https://wiki.")
	if !ok || domain == "" {
		t.Fatal("expected the configured wiki host")
	}
	address := "domain-user@" + strings.ToUpper(domain)
	if err := f.h.PoissonAccounts.Set(t.Context(), testUserID, address, "domain-pw"); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		slug string
		body map[string]any
		want string
	}{
		{"confluence", map[string]any{"use_personal_account": true, "username": "ignored"}, "domain-user"},
		{"sonarqube", map[string]any{"use_personal_account": true}, "domain-user"},
		{"ones", map[string]any{"use_personal_account": true}, "domain-user"},
		{"devops", map[string]any{"use_personal_account": true}, "domain-user"},
		{"nexus", map[string]any{"use_personal_account": true}, address},
		{"confluence", map[string]any{"username": address, "password": "domain-pw"}, address},
		{"sonarqube", map[string]any{"username": address, "password": "domain-pw"}, address},
		{"ones", map[string]any{"username": address, "password": "domain-pw"}, address},
		{"devops", map[string]any{"username": address, "password": "domain-pw"}, address},
	} {
		mu.Lock()
		calls = nil
		mu.Unlock()
		w := f.connectSite(t, tc.slug, tc.body)
		if w.Code != http.StatusOK {
			t.Fatalf("%s connect: %d", tc.slug, w.Code)
		}
		mu.Lock()
		correct := len(calls) == 1 && calls[0].username == tc.want && calls[0].secret == "domain-pw"
		mu.Unlock()
		if !correct {
			t.Errorf("%s did not receive the expected login exactly once", tc.slug)
		}
		dbfx.QueryRow(t, `SELECT username FROM site_app_connection WHERE workspace_id = $1 AND owner_id = $2 AND app_slug = $3 AND status = 'active'`, testWorkspaceID, testUserID, tc.slug).Scan(&savedUser)
		if savedUser != tc.want {
			t.Errorf("%s saved a different login from the one expected for tool calls", tc.slug)
		}
		if tc.body["use_personal_account"] == true {
			// Reopening the dialog compares this login with the connected one.
			info := httptest.NewRecorder()
			req := appsReqAs(t, testUserID, http.MethodGet, "/api/apps/site/"+tc.slug+"/info", nil)
			f.h.GetSiteAppInfo(info, withURLParam(req, "slug", tc.slug))
			if info.Code != http.StatusOK || json.Unmarshal(info.Body.Bytes(), &payload) != nil ||
				!payload.PersonalAccount.Configured || payload.PersonalAccount.Username != savedUser {
				t.Errorf("the %s dialog no longer recognizes the saved account", tc.slug)
			}
		}
	}

	if err := f.h.PoissonAccounts.Delete(t.Context(), testUserID); err != nil {
		t.Fatal(err)
	}
	w = f.connectSite(t, "confluence", map[string]any{"use_personal_account": true})
	var got struct {
		Error string `json:"error"`
		Code  string `json:"code"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusBadRequest || got.Code != "personal_account_missing" || got.Error == "" {
		t.Fatalf("missing personal account: %d %s", w.Code, w.Body.String())
	}
	f.h.PoissonAccounts = nil
	w = f.connectSite(t, "confluence", map[string]any{"use_personal_account": true})
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusServiceUnavailable || got.Code != "personal_account_unavailable" {
		t.Fatalf("unavailable personal account: %d %s", w.Code, w.Body.String())
	}
}

func TestSiteAppOnesPersonalToken(t *testing.T) {
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "{}")
	prev := testHandler.RelaySessions
	t.Cleanup(func() { testHandler.RelaySessions = prev })
	testHandler.RelaySessions = relay.NewSessions(testPool)
	box, err := secretbox.New(bytes.Repeat([]byte{7}, secretbox.KeySize))
	if err != nil {
		t.Fatal(err)
	}
	f := newAppsFixture(t, func(cfg *connectedapps.Config) {
		cfg.SecretBox, cfg.DB, cfg.RelaySessions = box, testPool, testHandler.RelaySessions
	})
	owner, err := f.h.Queries.GetUser(t.Context(), parseUUID(testUserID))
	if err != nil {
		t.Fatal(err)
	}
	jwt, err := testHandler.issueJWT(owner, true)
	if err != nil {
		t.Fatal(err)
	}
	cookies := httptest.NewRecorder()
	if err := auth.SetAuthCookies(cookies, jwt); err != nil {
		t.Fatal(err)
	}
	hash := auth.HashToken(uuid.NewString())
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "site-test", "credential_hash": hash})
	t.Cleanup(func() {
		dbfx.Exec(t, "DELETE FROM site_app_connection WHERE workspace_id=$1 AND owner_id=$2", testWorkspaceID, testUserID)
	})
	send := func(slug, relayID, password string, csrf bool) *httptest.ResponseRecorder {
		r := appsReqAs(t, testUserID, http.MethodPost, relayTestOrigin+"/api/apps/site/"+slug+"/connect", map[string]any{
			"use_relay": relayID != "", "relay_id": relayID, "ones_mcp_token": "fixture-grant", "password": password,
		})
		r.Header.Set("Origin", relayTestOrigin)
		for _, c := range cookies.Result().Cookies() {
			r.AddCookie(c)
			if csrf && c.Name == auth.SessionCSRFCookieName {
				r.Header.Set(auth.CSRFHeaderName, c.Value)
			}
		}
		w := httptest.NewRecorder()
		f.h.ConnectSiteApp(w, withURLParam(r, "slug", slug))
		return w
	}
	if w := send("ones", station, "", false); w.Code != 403 {
		t.Fatalf("missing CSRF: %d", w.Code)
	}
	for _, bad := range [][3]string{{"ones", "", ""}, {"ones", uuid.NewString(), ""}, {"confluence", station, ""}, {"ones", station, "secret"}} {
		if w := send(bad[0], bad[1], bad[2], true); w.Code != 400 {
			t.Fatalf("invalid binding: %d", w.Code)
		}
	}
	exchange := relayTestCall(t, station, hash)
	for _, tc := range []struct {
		email string
		code  int
	}{{"unrelated@example.test", 400}, {owner.Email, 200}} {
		w, meta := exchange("", func() *httptest.ResponseRecorder { return send("ones", station, "", true) }, 200, fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"uuid":"user1","email":%q}}}`, tc.email))
		if w.Code != tc.code || meta.Auth.PAT != "fixture-grant" || meta.Auth.Username != "" || meta.Auth.Secret != "" || meta.Adapter != "ones" || strings.Contains(w.Body.String(), "fixture-grant") {
			t.Fatalf("incorrect verification or binding: %d", w.Code)
		}
		if tc.code != 200 && dbfx.Count(t, "SELECT count(*) FROM site_app_connection WHERE owner_id=$1 AND workspace_id=$2", testUserID, testWorkspaceID) != 0 {
			t.Fatal("saved mismatched token")
		}
	}
	var sealed []byte
	dbfx.QueryRow(t, "SELECT mcp_token FROM site_app_connection WHERE owner_id=$1 AND workspace_id=$2 AND relay_id=$3 AND password IS NULL AND app_slug='ones'", testUserID, testWorkspaceID, station).Scan(&sealed)
	plain, err := box.Open(sealed)
	if err != nil || string(plain) != "fixture-grant" {
		t.Fatal("missing sealed token")
	}
	w, meta := exchange("", func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		f.h.ListAppTools(w, appsReqAs(t, testUserID, http.MethodGet, "/api/apps/tools?toolkit_slug=ones", nil))
		return w
	}, 200, `{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"who_am_i"}]}}`)
	if w.Code != 200 || meta.Auth.PAT != "fixture-grant" || meta.Adapter != "ones" || !strings.Contains(w.Body.String(), "who_am_i") {
		t.Fatal("expected only the official ONES tools")
	}
}

func TestSiteAppOnesPersonalAPIKey(t *testing.T) {
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "{}")
	prev := testHandler.RelaySessions
	t.Cleanup(func() { testHandler.RelaySessions = prev })
	testHandler.RelaySessions = relay.NewSessions(testPool)
	box, err := secretbox.New(bytes.Repeat([]byte{7}, secretbox.KeySize))
	if err != nil {
		t.Fatal(err)
	}
	f := newAppsFixture(t, func(cfg *connectedapps.Config) {
		cfg.SecretBox, cfg.DB, cfg.RelaySessions = box, testPool, testHandler.RelaySessions
	})
	owner, err := f.h.Queries.GetUser(t.Context(), parseUUID(testUserID))
	if err != nil {
		t.Fatal(err)
	}
	jwt, err := testHandler.issueJWT(owner, true)
	if err != nil {
		t.Fatal(err)
	}
	cookies := httptest.NewRecorder()
	if err := auth.SetAuthCookies(cookies, jwt); err != nil {
		t.Fatal(err)
	}
	hash := auth.HashToken(uuid.NewString())
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "site-key-test", "credential_hash": hash})
	t.Cleanup(func() {
		dbfx.Exec(t, "DELETE FROM site_app_connection WHERE workspace_id=$1 AND owner_id=$2", testWorkspaceID, testUserID)
	})
	send := func(body map[string]any) *httptest.ResponseRecorder {
		payload := map[string]any{"use_relay": true, "relay_id": station}
		for key, value := range body {
			payload[key] = value
		}
		r := appsReqAs(t, testUserID, http.MethodPost, relayTestOrigin+"/api/apps/site/ones/connect", payload)
		r.Header.Set("Origin", relayTestOrigin)
		for _, c := range cookies.Result().Cookies() {
			r.AddCookie(c)
			if c.Name == auth.SessionCSRFCookieName {
				r.Header.Set(auth.CSRFHeaderName, c.Value)
			}
		}
		w := httptest.NewRecorder()
		f.h.ConnectSiteApp(w, withURLParam(r, "slug", "ones"))
		return w
	}
	if w := send(map[string]any{"ones_api_key": "fixture-api-key", "password": "secret"}); w.Code != 400 {
		t.Fatalf("mixed credentials: %d %s", w.Code, w.Body.String())
	}
	if w := send(map[string]any{"ones_api_key": ""}); w.Code != 400 {
		t.Fatalf("empty token: %d %s", w.Code, w.Body.String())
	}
	exchange := relayTestCall(t, station, hash)
	w, meta := exchange("", func() *httptest.ResponseRecorder {
		return send(map[string]any{"ones_api_key": "fixture-api-key"})
	}, 200, `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\"api_key\":\"fixture-api-key\",\"teams\":[\"team-1\"]}"}]}}`)
	if w.Code != 200 || meta.Adapter != "ones-wiki" || meta.Auth.PAT != "fixture-api-key" || meta.Auth.Username != "" || meta.Auth.Secret != "" {
		t.Fatalf("incorrect key verification: %d %s", w.Code, w.Body.String())
	}
	var sealed []byte
	dbfx.QueryRow(t, "SELECT api_key FROM site_app_connection WHERE owner_id=$1 AND workspace_id=$2 AND relay_id=$3 AND password IS NULL AND mcp_token IS NULL AND app_slug='ones'", testUserID, testWorkspaceID, station).Scan(&sealed)
	plain, err := box.Open(sealed)
	if err != nil || string(plain) != "fixture-api-key" {
		t.Fatal("missing sealed API key")
	}
	w, meta = exchange("", func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		f.h.ListAppTools(w, appsReqAs(t, testUserID, http.MethodGet, "/api/apps/tools?toolkit_slug=ones", nil))
		return w
	}, 200, `{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"wiki_read_page"}]}}`)
	if w.Code != 200 || meta.Adapter != "ones-wiki" || meta.Auth.PAT != "fixture-api-key" || !strings.Contains(w.Body.String(), "wiki_read_page") {
		t.Fatalf("expected only the wiki tools: %d %s", w.Code, w.Body.String())
	}
}

func TestSiteAppConfluencePersonalToken(t *testing.T) {
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "{}")
	prev := testHandler.RelaySessions
	t.Cleanup(func() { testHandler.RelaySessions = prev })
	testHandler.RelaySessions = relay.NewSessions(testPool)
	box, err := secretbox.New(bytes.Repeat([]byte{7}, secretbox.KeySize))
	if err != nil {
		t.Fatal(err)
	}
	f := newAppsFixture(t, func(cfg *connectedapps.Config) {
		cfg.SecretBox, cfg.DB, cfg.RelaySessions = box, testPool, testHandler.RelaySessions
	})
	owner, err := f.h.Queries.GetUser(t.Context(), parseUUID(testUserID))
	if err != nil {
		t.Fatal(err)
	}
	jwt, err := testHandler.issueJWT(owner, true)
	if err != nil {
		t.Fatal(err)
	}
	cookies := httptest.NewRecorder()
	if err := auth.SetAuthCookies(cookies, jwt); err != nil {
		t.Fatal(err)
	}
	hash := auth.HashToken(uuid.NewString())
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "site-pat-test", "credential_hash": hash})
	t.Cleanup(func() {
		dbfx.Exec(t, "DELETE FROM site_app_connection WHERE workspace_id=$1 AND owner_id=$2", testWorkspaceID, testUserID)
	})
	send := func(body map[string]any) *httptest.ResponseRecorder {
		payload := map[string]any{"use_relay": true, "relay_id": station}
		for key, value := range body {
			payload[key] = value
		}
		r := appsReqAs(t, testUserID, http.MethodPost, relayTestOrigin+"/api/apps/site/confluence/connect", payload)
		r.Header.Set("Origin", relayTestOrigin)
		for _, c := range cookies.Result().Cookies() {
			r.AddCookie(c)
			if c.Name == auth.SessionCSRFCookieName {
				r.Header.Set(auth.CSRFHeaderName, c.Value)
			}
		}
		w := httptest.NewRecorder()
		f.h.ConnectSiteApp(w, withURLParam(r, "slug", "confluence"))
		return w
	}
	for _, body := range []map[string]any{
		{"confluence_pat": ""},
		{"confluence_pat": "fixture-pat", "password": "secret"},
		{"confluence_pat": "fixture-pat", "ones_mcp_token": "fixture-grant"},
		{"confluence_pat": "fixture-pat", "use_personal_account": true},
	} {
		if w := send(body); w.Code != 400 {
			t.Fatalf("invalid PAT request %v: %d %s", body, w.Code, w.Body.String())
		}
	}
	exchange := relayTestCall(t, station, hash)
	w, meta := exchange("", func() *httptest.ResponseRecorder {
		return send(map[string]any{"confluence_pat": "fixture-pat"})
	}, 200, `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{}"}]}}`)
	if w.Code != 200 || meta.Adapter != "confluence" || meta.Auth.PAT != "fixture-pat" || meta.Auth.Username != "" || meta.Auth.Secret != "" || !strings.Contains(w.Body.String(), "confluence_personal_token") {
		t.Fatalf("incorrect PAT verification: %d %s", w.Code, w.Body.String())
	}
	var sealed []byte
	dbfx.QueryRow(t, "SELECT access_token FROM site_app_connection WHERE owner_id=$1 AND workspace_id=$2 AND relay_id=$3 AND password IS NULL AND app_slug='confluence'", testUserID, testWorkspaceID, station).Scan(&sealed)
	plain, err := box.Open(sealed)
	if err != nil || string(plain) != "fixture-pat" {
		t.Fatal("missing sealed Confluence PAT")
	}
	w, meta = exchange("", func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		f.h.ListAppTools(w, appsReqAs(t, testUserID, http.MethodGet, "/api/apps/tools?toolkit_slug=confluence", nil))
		return w
	}, 200, `{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"confluence_search_pages"}]}}`)
	if w.Code != 200 || meta.Adapter != "confluence" || meta.Auth.PAT != "fixture-pat" || !strings.Contains(w.Body.String(), "confluence_search_pages") {
		t.Fatalf("expected the Confluence tools: %d %s", w.Code, w.Body.String())
	}
}
