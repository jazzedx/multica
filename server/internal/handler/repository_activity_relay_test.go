package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestRepositoryActivityRelay(t *testing.T) {
	const origin = "https://app.example.test"
	const target = "https://git.example.test/install"
	const project = "group/subgroup/repo"
	const account = "activity-reader"
	const personal = "fixture-personal-access"
	const fixed = "fixture-connection-access"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("JWT_SECRET", strings.Repeat("s", 40))
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	ws := dbfx.Workspace(t, "Activity", "activity-"+uuid.NewString(), testutil.Cols{"repos": fmt.Sprintf(`[{"url":%q}]`, target+"/"+project+".git")})
	user := dbfx.User(t, "Reader", "activity-reader@example.test")
	peer := dbfx.User(t, "Peer", "activity-peer@example.test")
	dbfx.Member(t, ws, user, "member")
	dbfx.Member(t, ws, peer, "owner")
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"workspace_id": ws, "id": uuid.NewString(), "name": "test", "credential_hash": "fixture", "platform": "linux"})
	conn := dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "relay_id": station, "provider": "gitlab", "instance_url": target, "auth_mode": "personal", "access_token_encrypted": "", "webhook_secret_encrypted": "fixture", "account_login": "", "connected_by_id": peer})
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := Handler{DB: testPool, Queries: testHandler.Queries, RelaySessions: relay.NewSessions(testPool), VCSSecretBox: box, PoissonAccounts: poissonaccount.FromEnv(testPool, origin, origin), cfg: Config{VCSIntegrationEnabled: true}}
	if err := h.PoissonAccounts.Set(t.Context(), user, account, personal); err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, `DELETE FROM user_poisson_account WHERE user_id=$1`, user)
	r := chi.NewRouter()
	r.Route("/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(h.Queries, "id"))
		h.RegisterRepositoryActivity(r)
	})
	root := "/workspaces/" + ws + "/repository-activity"
	sessions := map[string]string{}
	for _, id := range []string{user, peer} {
		u, err := h.Queries.GetUser(t.Context(), parseUUID(id))
		if err != nil {
			t.Fatal(err)
		}
		sessions[id], err = h.issueJWT(u, true)
		if err != nil {
			t.Fatal(err)
		}
	}
	call := func(scheme, path, member, actor string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", scheme+"://app.example.test"+path, nil)
		req.Header.Set("X-User-ID", member)
		if actor != "no_cookie" {
			req.AddCookie(&http.Cookie{Name: auth.AuthCookieName, Value: sessions[member]})
		}
		if actor == "bearer" {
			req.Header.Set("Authorization", "Bearer "+sessions[member])
		}
		if actor == "task_token" {
			req.Header.Set("X-Actor-Source", actor)
			req.Header.Set("X-Workspace-ID", ws)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	check := func(w *httptest.ResponseRecorder, code int, fragment string) {
		t.Helper()
		for _, sensitive := range []string{account, personal, fixed} {
			if strings.Contains(w.Body.String(), sensitive) {
				t.Fatal("response included credential material")
			}
		}
		if w.Code != code || !strings.Contains(w.Body.String(), fragment) {
			t.Fatalf("expected HTTP %d containing %q, got HTTP %d", code, fragment, w.Code)
		}
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{}`)
	check(call("https", root, user, ""), 200, `"status":"unconfigured"`)
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", fmt.Sprintf(`{%q:[%q]}`, station, target))
	list := call("https", root, user, "")
	check(list, 200, `"status":"ready"`)
	var result struct {
		Repositories []repositorySource `json:"repositories"`
	}
	if json.Unmarshal(list.Body.Bytes(), &result) != nil || len(result.Repositories) != 1 {
		t.Fatal("missing source")
	}
	path := root + "/" + result.Repositories[0].ID
	check(call("https", root, peer, ""), 200, `"status":"unconfigured"`)
	check(call("https", path, peer, ""), 403, "denied")
	for _, actor := range []string{"task_token", "no_cookie", "bearer"} {
		check(call("https", root, user, actor), 200, `"status":"unconfigured"`)
		check(call("https", path, user, actor), 403, "denied")
	}
	check(call("http", path, user, ""), 503, "HTTPS")
	check(call("https", path, user, ""), 503, "offline")

	sockets := chi.NewRouter()
	sockets.Get("/connect", func(w http.ResponseWriter, r *http.Request) {
		h.RelaySessions.Connect(w, r, parseUUID(ws), parseUUID(station), "fixture")
	})
	sockets.Get("/call/{id}", func(w http.ResponseWriter, r *http.Request) {
		h.RelaySessions.AcceptCall(w, r, parseUUID(ws), parseUUID(station), chi.URLParam(r, "id"))
	})
	server := httptest.NewTLSServer(sockets)
	defer server.Close()
	dial := func(path string) *websocket.Conn {
		t.Helper()
		d := websocket.Dialer{TLSClientConfig: server.Client().Transport.(*http.Transport).TLSClientConfig}
		c, _, err := d.Dial("wss"+strings.TrimPrefix(server.URL, "https")+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	control := dial("/connect")
	defer control.Close()
	for deadline := time.Now().Add(3 * time.Second); ; {
		var online bool
		dbfx.QueryRow(t, `SELECT session_id IS NOT NULL FROM workspace_relay WHERE id=$1`, station).Scan(&online)
		if online {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("station did not connect")
		}
		time.Sleep(time.Millisecond)
	}
	invCh := make(chan wire.Invoke, 16)
	go func() {
		for {
			var inv wire.Invoke
			if err := control.ReadJSON(&inv); err != nil {
				close(invCh)
				return
			}
			invCh <- inv
		}
	}()
	type reply struct {
		path, body string
		code       int
	}
	serveAPI := func(inv wire.Invoke, mode, login, secret string, api func(string) (int, string)) {
		t.Helper()
		c := dial("/call/" + inv.ID)
		defer c.Close()
		c.SetReadDeadline(time.Now().Add(3 * time.Second))
		var meta wire.Request
		if c.ReadJSON(&meta) != nil || meta.Operation != "api" || meta.Kind != "gitlab" || meta.Repository != "" || meta.ActivityPath != "" || meta.ContentLength <= 0 || meta.Auth.Mode != mode || meta.Auth.Username != login || meta.Auth.Secret != secret {
			t.Fatal("unexpected project lookup request")
		}
		var payload strings.Builder
		for {
			typ, p, err := c.ReadMessage()
			if err != nil {
				t.Fatal("failed to read project lookup body")
			}
			if typ == websocket.TextMessage {
				break
			}
			payload.Write(p)
		}
		status, body := 200, "[]"
		if api != nil {
			status, body = api(payload.String())
		}
		envelope, err := json.Marshal(map[string]any{"status": status, "body": json.RawMessage(body)})
		if err != nil {
			t.Fatal(err)
		}
		if c.WriteJSON(wire.Response{Type: "response", Status: 200, ContentType: "application/json"}) != nil || c.WriteMessage(websocket.BinaryMessage, envelope) != nil || c.WriteJSON(wire.End{Type: "end"}) != nil {
			t.Fatal("failed to write project lookup reply")
		}
	}
	exchangeWith := func(endpoint, member, mode, login, secret string, api func(string) (int, string), replies ...reply) *httptest.ResponseRecorder {
		t.Helper()
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- call("https", endpoint, member, "") }()
		pending := replies
		timeout := time.After(5 * time.Second)
		for {
			select {
			case w := <-done:
				if len(pending) != 0 {
					t.Fatalf("activity request finished with %d expected replies unused", len(pending))
				}
				return w
			case inv, ok := <-invCh:
				if !ok {
					t.Fatal("station control closed")
				}
				if inv.ResourceID != conn || inv.Kind != "gitlab" {
					t.Fatalf("missing scoped activity invocation")
				}
				if inv.Operation == "api" {
					serveAPI(inv, mode, login, secret, api)
					continue
				}
				if inv.Operation != "repository_activity" || len(pending) == 0 {
					t.Fatalf("unexpected relay operation %q", inv.Operation)
				}
				expected := pending[0]
				pending = pending[1:]
				c := dial("/call/" + inv.ID)
				c.SetReadDeadline(time.Now().Add(3 * time.Second))
				var meta wire.Request
				var end wire.End
				if c.ReadJSON(&meta) != nil || c.ReadJSON(&end) != nil || end.Type != "end" || meta.Target != target || meta.Repository != project || meta.ResourceID != conn || meta.Operation != inv.Operation || meta.ContentLength != 0 || meta.Auth.Mode != mode || meta.Auth.Username != login || meta.Auth.Secret != secret {
					t.Fatal("unexpected relay binding or credential")
				}
				u, err := url.ParseRequestURI(meta.ActivityPath)
				if err != nil || u.Path != expected.path || u.RawQuery == "" {
					t.Fatal("unexpected project-relative activity request")
				}
				if c.WriteJSON(wire.Response{Type: "response", Status: expected.code, ContentType: "application/json"}) != nil || c.WriteMessage(websocket.BinaryMessage, []byte(expected.body)) != nil || c.WriteJSON(wire.End{Type: "end"}) != nil {
					t.Fatal("failed to write relay reply")
				}
				c.Close()
			case <-timeout:
				t.Fatal("activity request did not finish")
			}
		}
	}
	exchange := func(endpoint, member, mode, login, secret string, replies ...reply) *httptest.ResponseRecorder {
		return exchangeWith(endpoint, member, mode, login, secret, nil, replies...)
	}
	exchangeAPI := func(endpoint, member, mode, login, secret string, n int, api func(string) (int, string)) *httptest.ResponseRecorder {
		t.Helper()
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- call("https", endpoint, member, "") }()
		served := 0
		timeout := time.After(5 * time.Second)
		for {
			select {
			case w := <-done:
				if served != n {
					t.Fatalf("cached project served %d API calls, want %d", served, n)
				}
				return w
			case inv, ok := <-invCh:
				if !ok {
					t.Fatal("station control closed")
				}
				if inv.ResourceID != conn || inv.Kind != "gitlab" || inv.Operation != "api" {
					t.Fatalf("expected a cached project API invocation, got %q", inv.Operation)
				}
				serveAPI(inv, mode, login, secret, api)
				served++
			case <-timeout:
				t.Fatal("activity request did not finish")
			}
		}
	}
	commits := "/repository/commits"
	check(exchange(path, user, "personal", account, personal, reply{commits, "[]", 200}, reply{"/merge_requests", "[]", 200}), 200, `"commits":[]`)
	sealed, err := h.sealVCSSecret(fixed)
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Exec(t, `UPDATE vcs_connection SET auth_mode='fixed', access_token_encrypted=$2 WHERE id=$1`, conn, sealed)
	check(call("https", root, peer, ""), 200, `"status":"ready"`)
	for _, failure := range []struct {
		upstream, status int
		fragment         string
	}{{401, 403, "denied"}, {403, 403, "update the relay"}, {404, 404, "not found"}, {429, 429, "rate limit"}, {400, 502, "update the relay"}, {413, 413, "size limit"}, {504, 504, "timed out"}} {
		check(exchange(path, peer, "fixed", "oauth2", fixed, reply{commits, personal, failure.upstream}), failure.status, failure.fragment)
	}
	sha := strings.Repeat("c", 40)
	detail := path + "/commits/" + sha
	commit := reply{commits + "/" + sha, fmt.Sprintf(`{"id":%q,"message":"change","committed_date":"2026-01-01T00:00:00Z"}`, sha), 200}
	diff := reply{commit.path + "/diff", `[{"new_path":"file.go","diff":"@@ -0,0 +1 @@\n+line\n"}]`, 200}
	w := exchange(detail, peer, "fixed", "oauth2", fixed, commit, diff, reply{commit.path + "/merge_requests", "[]", 200})
	check(w, 200, "file.go")
	var files struct{ Files []struct{ ID string } }
	if json.Unmarshal(w.Body.Bytes(), &files) != nil || len(files.Files) != 1 || files.Files[0].ID == "" {
		t.Fatal("missing file ID")
	}
	check(exchange(detail+"/files/"+files.Files[0].ID, peer, "fixed", "oauth2", fixed, commit, diff), 200, "+line")

	// A project path answered 404 (a proxy or GitLab refusing the encoded
	// slash) is retried by numeric project id through the API operation; the
	// resolved id is then reused without another path attempt.
	const numericID = 4242
	commitRow := fmt.Sprintf(`[{"id":%q,"message":"numeric-commit","committed_date":%q,"author_name":"reader","stats":{"additions":1,"deletions":0}}]`, sha, time.Now().UTC().Add(-time.Hour).Format(time.RFC3339))
	numericCalls := 0
	numericAPI := func(payload string) (int, string) {
		numericCalls++
		var req struct{ Method, Path string }
		if json.Unmarshal([]byte(payload), &req) != nil || req.Method != "GET" {
			t.Fatal("invalid project API request")
		}
		if strings.Contains(req.Path, "%2F") || strings.Contains(req.Path, "%2f") {
			t.Fatalf("project API path kept an encoded slash: %q", req.Path)
		}
		switch {
		case strings.HasPrefix(req.Path, "projects?") && strings.Contains(req.Path, "search=repo"):
			return 200, fmt.Sprintf(`[{"id":%d,"path_with_namespace":%q}]`, numericID, project)
		case strings.HasPrefix(req.Path, fmt.Sprintf("projects/%d/repository/commits?", numericID)):
			return 200, commitRow
		case strings.HasPrefix(req.Path, fmt.Sprintf("projects/%d/merge_requests?", numericID)):
			return 200, `[]`
		default:
			t.Fatalf("unexpected project API path %q", req.Path)
			return 0, ""
		}
	}
	w = exchangeWith(path, peer, "fixed", "oauth2", fixed, numericAPI, reply{commits, personal, 404})
	check(w, 200, "numeric-commit")
	if numericCalls != 3 {
		t.Fatalf("numeric fallback made %d API calls", numericCalls)
	}
	numericCalls = 0
	// The second load reuses the cached project id: only the numeric commits
	// and merge listings go out, never the path form again.
	check(exchangeAPI(path, peer, "fixed", "oauth2", fixed, 2, numericAPI), 200, "numeric-commit")
	if numericCalls != 2 {
		t.Fatalf("cached project made %d API calls", numericCalls)
	}

	dbfx.Exec(t, `UPDATE workspace_relay SET last_seen_at=now()-interval '3 minutes' WHERE id=$1`, station)
	check(call("https", path, peer, ""), 503, "offline")
}
