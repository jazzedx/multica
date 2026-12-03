//go:build poisson_integration

package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"github.com/golang-jwt/jwt/v5"
	"github.com/gorilla/websocket"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func poissonKey() string {
	var key [32]byte
	rand.Read(key[:])
	return hex.EncodeToString(key[:])
}

// The real broker and dispatcher use HTTPS. Give the broker the same test
// certificate as Multica so both endpoints use the test client's trust store.
func poissonBroker(t *testing.T, server *httptest.Server, token string) string {
	t.Helper()
	dir := t.TempDir()
	cert := server.TLS.Certificates[0]
	key, err := x509.MarshalPKCS8PrivateKey(cert.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	write := func(name string, data []byte) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	certFile := write("cert.pem", pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]}))
	keyFile := write("key.pem", pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: key}))
	t.Setenv("POISSON_BROKER_TOKEN_FILE", write("token", []byte(token)))
	python := os.Getenv("POISSON_TEST_PYTHON")
	if python == "" {
		python = "python3"
	}
	if !filepath.IsAbs(os.Getenv("POISSON_BROKER_DIR")) {
		t.Fatal("set POISSON_BROKER_DIR to the absolute personal-connections directory")
	}
	cmd := exec.CommandContext(t.Context(), python, "-B", "testdata/poisson_test_broker.py", certFile, keyFile)
	cmd.Stderr = os.Stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	scanner := bufio.NewScanner(out)
	if !scanner.Scan() {
		t.Fatal("test broker did not announce a listening port")
	}
	port, err := strconv.Atoi(scanner.Text())
	if err != nil || port <= 0 || port > 65535 {
		t.Fatal("invalid broker port")
	}
	return fmt.Sprintf("https://127.0.0.1:%d/internal/query", port)
}

type poissonClient struct {
	client *http.Client
	origin string
}

func (p poissonClient) request(t *testing.T, method, path, workspace, authorization string, body any, status int, dst any) {
	t.Helper()
	var payload io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		payload = bytes.NewReader(data)
	}
	r, err := http.NewRequestWithContext(t.Context(), method, p.origin+path, payload)
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	if workspace != "" {
		r.Header.Set("X-Workspace-ID", workspace)
	}
	if authorization != "" {
		r.Header.Set("Authorization", authorization)
	}
	if p.client.Jar != nil {
		r.Header.Set("Origin", p.origin)
		for _, c := range p.client.Jar.Cookies(r.URL) {
			if c.Name == auth.SessionCSRFCookieName {
				r.Header.Set(auth.CSRFHeaderName, c.Value)
			}
		}
	}
	res, err := p.client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != status {
		t.Fatalf("%s %s returned %d, want %d", method, path, res.StatusCode, status)
	}
	if dst != nil {
		if err := json.NewDecoder(res.Body).Decode(dst); err != nil {
			t.Fatal(err)
		}
	}
}

func TestPoissonTwoUserChat(t *testing.T) {
	for _, mode := range []string{"email", "password"} {
		t.Run(mode, func(t *testing.T) { runPoissonTwoUserChat(t, mode) })
	}
}

func runPoissonTwoUserChat(t *testing.T, mode string) {
	t.Setenv("MULTICA_AUTH_MODE", mode)
	t.Setenv("RATE_LIMIT_AUTH", "100")
	t.Setenv("RATE_LIMIT_AUTH_VERIFY", "100")
	pool := testutil.IsolatedDB(t, os.Getenv("POISSON_TEST_DATABASE_URL"))
	// Requests begin only after the full router is configured.
	var router http.Handler
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { router.ServeHTTP(w, r) }))
	defer server.Close()
	token := poissonKey()
	t.Setenv("APP_ENV", "production")
	t.Setenv("JWT_SECRET", poissonKey())
	t.Setenv("SMTP_HOST", "fixture.invalid")
	if mode == "password" {
		t.Setenv("SMTP_HOST", "")
		t.Setenv("RESEND_API_KEY", "")
	}
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", poissonKey())
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	for _, key := range []string{"MULTICA_PUBLIC_URL", "MULTICA_APP_URL", "FRONTEND_ORIGIN"} {
		t.Setenv(key, server.URL)
	}
	t.Setenv("MULTICA_POISSON_QUERY_URL", poissonBroker(t, server, token))
	t.Setenv("MULTICA_POISSON_BROKER_TOKEN", token)
	saved := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport.(*http.Transport).Clone()
	defer func() { http.DefaultTransport = saved }()
	type message struct{ email, code string }
	mail := make(chan message, 2)
	email := service.NewEmailService()
	email.SetVerificationCodeSender(func(to, code string) error { mail <- message{to, code}; return nil })
	hub := realtime.NewHub()
	go hub.Run()
	router, _ = NewRouterWithOptions(pool, hub, events.New(), analytics.NoopClient{}, nil, RouterOptions{EmailService: email})
	type member struct {
		browser              poissonClient
		id, daemonAuth, pass string
	}
	api := poissonClient{server.Client(), server.URL}
	settings := "/api/me/poisson-account"
	var enrollmentBinary string
	if mode == "password" {
		enrollmentBinary = filepath.Join(t.TempDir(), "password-enroll")
		cmd := exec.CommandContext(t.Context(), "go", "build", "-o", enrollmentBinary, "../password-enroll")
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("build enrollment command: %s", output)
		}
	}
	login := func(name string) member {
		t.Helper()
		addr := name + "@example.test"
		jar, err := cookiejar.New(nil)
		if err != nil {
			t.Fatal(err)
		}
		browser := poissonClient{&http.Client{Jar: jar, Transport: api.client.Transport, Timeout: 10 * time.Second}, server.URL}
		if mode == "password" {
			f := testutil.New(pool, "", "")
			id := f.User(t, name, addr)
			dir := t.TempDir()
			if err := os.Chmod(dir, 0700); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(dir, "activation")
			enroll := func(file string, success bool) {
				t.Helper()
				cmd := exec.CommandContext(t.Context(), enrollmentBinary, "-email", addr, "-out", file)
				cmd.Env = append(os.Environ(), "DATABASE_URL="+pool.Config().ConnString())
				output, err := cmd.CombinedOutput()
				if (err == nil) != success || (success && len(output) != 0) {
					t.Fatal("unexpected enrollment result")
				}
			}
			enroll(path, true)
			enroll(path, false)
			info, err := os.Stat(path)
			if err != nil || info.Mode().Perm() != 0600 {
				t.Fatal("activation file must be private")
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			activation := strings.TrimSpace(string(raw))
			pass := poissonKey()
			activationBody := map[string]string{"identifier": strings.ToUpper(name), "activation": activation, "new_password": pass}
			credentials := map[string]string{"identifier": addr, "password": pass}
			browser.request(t, "POST", "/auth/send-code", "", "", map[string]string{"email": addr}, 404, nil)
			browser.request(t, "POST", "/auth/verify-code", "", "", nil, 404, nil)
			browser.request(t, "POST", "/auth/google", "", "", nil, 404, nil)
			browser.request(t, "POST", "/auth/password/login", "", "", credentials, 401, nil)
			browser.request(t, "POST", "/auth/password/activate", "", "", activationBody, 204, nil)
			browser.request(t, "GET", "/api/me", "", "", nil, 401, nil)
			browser.request(t, "POST", "/auth/password/activate", "", "", activationBody, 401, nil)
			enroll(filepath.Join(dir, "second"), false)
			if name == "alice" {
				f.User(t, "Other Alice", "alice@other.test")
				browser.request(t, "POST", "/auth/password/login", "", "", map[string]string{"identifier": "alice", "password": pass}, 401, nil)
			} else {
				credentials["identifier"] = strings.ToUpper(name)
			}
			var logged struct {
				Token string
				User  struct{ ID string }
			}
			browser.request(t, "POST", "/auth/password/login", "", "", credentials, 200, &logged)
			if logged.User.ID != id || logged.Token != "" {
				t.Fatal("missing member or token leaked into response")
			}
			browser.request(t, "PUT", settings, "", "", map[string]string{"username": name, "password": "fixture-" + name}, 204, nil)
			var cli struct{ Token string }
			browser.request(t, "POST", "/api/cli-token", "", "", nil, 200, &cli)
			if cli.Token == "" {
				t.Fatal("missing CLI token")
			}
			return member{browser, id, "Bearer " + cli.Token, pass}
		}
		browser.request(t, "POST", "/auth/send-code", "", "", map[string]string{"email": addr}, 200, nil)
		var m message
		select {
		case m = <-mail:
		case <-time.After(time.Second):
			t.Fatal("missing verification email")
		}
		if m.email != addr {
			t.Fatal("unexpected email recipient")
		}
		var logged struct {
			Token string
			User  struct{ ID string }
		}
		browser.request(t, "POST", "/auth/verify-code", "", "", map[string]string{"email": addr, "code": m.code}, 200, &logged)
		if logged.User.ID == "" || logged.Token == "" {
			t.Fatal("missing login identity")
		}
		browser.request(t, "PUT", settings, "", "", map[string]string{"username": name, "password": "fixture-" + name}, 204, nil)
		return member{browser, logged.User.ID, "Bearer " + logged.Token, ""}
	}
	alice, bob := login("alice"), login("bob")
	if alice.id == bob.id {
		t.Fatal("expected distinct Multica identities")
	}
	f := testutil.New(pool, "", alice.id)
	shared := f.Workspace(t, "Shared", "shared")
	second := f.Workspace(t, "Second", "second")
	f.Member(t, shared, alice.id, "owner")
	f.Member(t, shared, bob.id, "member")
	f.Member(t, second, alice.id, "owner")
	type endpoint struct {
		URL     string
		Headers map[string]string
	}
	type target struct{ runtime, agent, workspace string }
	setup := func(ws string) target {
		fx := testutil.New(pool, ws, alice.id)
		rt := fx.Runtime(t, "Chat runtime")
		ag := fx.Agent(t, "Chat agent", rt, testutil.Cols{"visibility": "workspace", "permission_mode": "public_to", "max_concurrent_tasks": 3})
		fx.Exec(t, `INSERT INTO agent_invocation_target (agent_id,target_type,target_id) VALUES ($1,'workspace',$2)`, ag, ws)
		return target{rt, ag, ws}
	}
	claim := func(user member, dst target) endpoint {
		t.Helper()
		var session struct{ ID string }
		user.browser.request(t, "POST", "/api/chat/sessions", dst.workspace, "", map[string]string{"agent_id": dst.agent}, 201, &session)
		var sent struct {
			TaskID string `json:"task_id"`
		}
		user.browser.request(t, "POST", "/api/chat/sessions/"+session.ID+"/messages", dst.workspace, "", map[string]string{"content": "Show my tasks"}, 201, &sent)
		var claim struct {
			Task struct {
				ID    string
				Agent struct {
					MCP struct {
						Servers map[string]endpoint `json:"mcpServers"`
					} `json:"mcp_config"`
				}
			}
		}
		api.request(t, "POST", "/api/daemon/runtimes/"+dst.runtime+"/tasks/claim", dst.workspace, alice.daemonAuth, nil, 200, &claim)
		ep := claim.Task.Agent.MCP.Servers["poisson-services"]
		if sent.TaskID == "" || claim.Task.ID != sent.TaskID || ep.URL != server.URL+"/api/poisson/mcp" || !strings.HasPrefix(ep.Headers["Authorization"], "Bearer ") {
			t.Fatal("daemon did not claim the submitted task with its MCP endpoint and authorization")
		}
		return ep
	}
	sharedAgent := setup(shared)
	t.Setenv("MULTICA_POISSON_SYNC_AGENT_ID", sharedAgent.agent)
	baselineRouter := router
	syncRouter, syncHandler := NewRouterWithOptions(pool, hub, events.New(), analytics.NoopClient{}, nil, RouterOptions{EmailService: email})
	// Substitute the daemon tunnel while exercising the on-demand helper through real pipes.
	if err := syncHandler.ConfigurePoissonRuntimeDispatch(sharedAgent.runtime, func(ctx context.Context, runtime string, payload []byte) ([]byte, error) {
		if runtime != sharedAgent.runtime {
			return nil, fmt.Errorf("wrong runtime")
		}
		python := os.Getenv("POISSON_TEST_PYTHON")
		if python == "" {
			python = "python3"
		}
		cmd := exec.CommandContext(ctx, python, "-I", "-B", "testdata/poisson_test_broker.py", "--stdio")
		cmd.Stdin = bytes.NewReader(payload)
		return cmd.Output()
	}); err != nil {
		t.Fatal(err)
	}
	router = syncRouter
	a, b, a2 := claim(alice, sharedAgent), claim(bob, sharedAgent), claim(alice, setup(second))
	type rpcReply struct {
		Error  *struct{ Code int }
		Result *struct {
			IsError bool
			Content []struct{ Text string }
		}
	}
	tool := func(ep endpoint, name string, args map[string]any) rpcReply {
		t.Helper()
		var reply rpcReply
		api.request(t, "POST", strings.TrimPrefix(ep.URL, server.URL), "", ep.Headers["Authorization"], map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}}, 200, &reply)
		return reply
	}
	query := func(ep endpoint, args map[string]any) rpcReply { return tool(ep, "ones_search_tasks", args) }
	syncArgs := map[string]any{"component": "ps-vertex-webs", "pr": "7", "before": strings.Repeat("b", 40), "merge": strings.Repeat("c", 40), "ticket": "VERT-7", "reviewers": "reviewer", "test_evidence": "fixture"}
	for _, call := range []struct {
		ep   endpoint
		name string
	}{{a, "alice"}, {b, "bob"}, {a, "alice"}} {
		reply := tool(call.ep, "gitlab_sync_preview", syncArgs)
		if reply.Result == nil || reply.Result.IsError || len(reply.Result.Content) != 1 {
			t.Fatal("sync preview not available")
		}
		var plan struct{ Branch, Status, Digest string }
		if json.Unmarshal([]byte(reply.Result.Content[0].Text), &plan) != nil || plan.Status != "preview" || plan.Branch != call.name+"/fea_VERT-7_pr7" || len(plan.Digest) != 64 {
			t.Fatal("incorrect member sync preview")
		}
	}
	if tool(a2, "gitlab_sync_preview", syncArgs).Error == nil {
		t.Fatal("sync exposed on another agent")
	}
	syncArgs["digest"] = strings.Repeat("0", 64)
	if tool(a, "gitlab_sync_publish", syncArgs).Error == nil {
		t.Fatal("unconfirmed publish accepted")
	}
	router = baselineRouter
	mine := map[string]any{"mine": true}
	expect := func(ep endpoint, name string) {
		t.Helper()
		reply := query(ep, mine)
		if reply.Error != nil || reply.Result == nil || reply.Result.IsError || len(reply.Result.Content) != 1 {
			t.Fatalf("expected successful mine query for %s", name)
		}
		var data struct {
			UserUUID string
			Items    []struct{ UUID, Title string }
		}
		if err := json.Unmarshal([]byte(reply.Result.Content[0].Text), &data); err != nil {
			t.Fatal(err)
		}
		if data.UserUUID != name || len(data.Items) != 1 || data.Items[0].UUID != name+"-task" || data.Items[0].Title != name+" ticket" {
			t.Fatalf("incorrect assignee or tasks for %s", name)
		}
	}
	expect(a, "alice")
	expect(b, "bob")
	expect(a2, "alice")
	expect(b, "bob")
	expect(a, "alice")
	invalid := query(a, map[string]any{"mine": true, "user_id": bob.id})
	if invalid.Error == nil || invalid.Error.Code != -32602 || invalid.Result != nil {
		t.Fatal("expected an invalid-arguments error for a caller-supplied user")
	}
	expect(a, "alice")
	if mode == "password" {
		// Tokens issued by the email-login deployment have no credential version.
		legacy, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"sub": alice.id, "exp": time.Now().Add(time.Hour).Unix()}).SignedString(auth.JWTSecret())
		if err != nil {
			t.Fatal(err)
		}
		for _, path := range []string{"/api/me", "/api/daemon/workspaces"} {
			api.request(t, "GET", path, "", "Bearer "+legacy, nil, 401, nil)
		}
		userURL, _ := url.Parse(server.URL)
		wsURL := "wss" + strings.TrimPrefix(server.URL, "https")
		dial := websocket.Dialer{Jar: alice.browser.client.Jar, TLSClientConfig: server.Client().Transport.(*http.Transport).TLSClientConfig}
		socket, _, err := dial.DialContext(t.Context(), wsURL+"/ws?workspace_id="+shared, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer socket.Close()
		daemonDial := websocket.Dialer{TLSClientConfig: dial.TLSClientConfig}
		daemonSocket, _, err := daemonDial.DialContext(t.Context(), wsURL+"/api/daemon/ws", http.Header{"Authorization": []string{alice.daemonAuth}})
		if err != nil {
			t.Fatal(err)
		}
		defer daemonSocket.Close()
		var pat struct{ Token string }
		alice.browser.request(t, "POST", "/api/tokens", "", "", map[string]string{"name": "fixture"}, 201, &pat)
		daemonToken := "mdt_" + poissonKey()
		f.Exec(t, `INSERT INTO daemon_token(token_hash,workspace_id,daemon_id,expires_at,owner_id) VALUES ($1,$2,'fixture-runtime',now()+interval '1 hour',$3)`, auth.HashToken(daemonToken), shared, alice.id)
		before := alice.browser.client.Jar.Cookies(userURL)
		newer := poissonKey()
		change := map[string]string{"current_password": poissonKey(), "new_password": newer}
		alice.browser.request(t, "POST", "/api/me/password", "", "", change, 401, nil)
		change["current_password"] = alice.pass
		alice.browser.request(t, "POST", "/api/me/password", "", "", change, 204, nil)
		alice.browser.client.Jar.SetCookies(userURL, before)
		alice.browser.request(t, "GET", "/api/me", "", "", nil, 401, nil)
		for _, c := range []*websocket.Conn{socket, daemonSocket} {
			_ = c.WriteJSON(map[string]string{"type": "ping"})
			c.SetReadDeadline(time.Now().Add(3 * time.Second))
			for {
				_, _, err := c.ReadMessage()
				if err != nil {
					if websocket.IsCloseError(err, websocket.CloseAbnormalClosure, websocket.CloseNormalClosure, websocket.CloseGoingAway) {
						break
					}
					t.Fatalf("revoked websocket did not close: %v", err)
				}
			}
		}
		api.request(t, "GET", "/api/daemon/workspaces", "", alice.daemonAuth, nil, 401, nil)
		api.request(t, "POST", "/api/auth/refresh", "", alice.daemonAuth, nil, 401, nil)
		privateRuntime := testutil.New(pool, shared, alice.id).Runtime(t, "Private local runtime", testutil.Cols{"daemon_id": "fixture-runtime", "runtime_mode": "local"})
		for _, token := range []string{pat.Token, daemonToken} {
			api.request(t, "GET", "/api/daemon/workspaces", "", "Bearer "+token, nil, 200, nil)
			c, _, err := daemonDial.DialContext(t.Context(), wsURL+"/api/daemon/ws?runtime_id="+privateRuntime, http.Header{"Authorization": []string{"Bearer " + token}})
			if err != nil {
				t.Fatal("native credential could not reconnect private runtime", err)
			}
			c.Close()
		}
		bob.browser.request(t, "GET", "/api/me", "", "", nil, 200, nil)
		creds := map[string]string{"identifier": "ALICE@example.test", "password": alice.pass}
		alice.browser.request(t, "POST", "/auth/password/login", "", "", creds, 401, nil)
		creds["password"] = newer
		alice.browser.request(t, "POST", "/auth/password/login", "", "", creds, 200, nil)
	}
	alice.browser.request(t, "DELETE", settings, "", "", nil, 204, nil)
	for _, ep := range []endpoint{a, a2} {
		reply := query(ep, mine)
		if reply.Error != nil || reply.Result == nil || !reply.Result.IsError || len(reply.Result.Content) != 1 || !strings.Contains(reply.Result.Content[0].Text, "Personal account unavailable") {
			t.Fatal("deleted account remained available to an existing chat")
		}
	}
	expect(b, "bob")
	if mode == "password" {
		t.Run("http opt-in", func(t *testing.T) {
			plain := httptest.NewServer(router)
			defer plain.Close()
			t.Setenv("FRONTEND_ORIGIN", plain.URL)
			t.Setenv("MULTICA_ALLOW_HTTP_PASSWORD_LOGIN", "")
			jar, _ := cookiejar.New(nil)
			browser := poissonClient{&http.Client{Jar: jar}, plain.URL}
			creds := map[string]string{"identifier": "bob", "password": bob.pass}
			path := "/auth/password/login"
			browser.request(t, "POST", path, "", "", creds, 503, nil)
			t.Setenv("MULTICA_ALLOW_HTTP_PASSWORD_LOGIN", "true")
			var cfg struct {
				PasswordAuth bool `json:"password_auth"`
				HTTPAllowed  bool `json:"password_http_allowed"`
			}
			browser.request(t, "GET", "/api/config", "", "", nil, 200, &cfg)
			if !cfg.PasswordAuth || !cfg.HTTPAllowed {
				t.Fatal("missing password capabilities")
			}
			browser.request(t, "POST", path, "", "", creds, 200, nil)
			u, _ := url.Parse(plain.URL)
			for _, cookie := range jar.Cookies(u) {
				if cookie.Name == auth.AuthCookieName {
					claims, err := auth.ParseSessionToken(cookie.Value)
					if err != nil || claims[auth.VerifiedLoginClaim] != nil {
						t.Fatal("HTTP sign-in carries verified claim")
					}
				}
			}
			browser.request(t, "GET", settings, "", "", nil, 503, nil)
			for _, tc := range []struct{ origin, host, path string }{{"", u.Host, path}, {"http://other.test", u.Host, path}, {plain.URL, "other.test", path}, {plain.URL, u.Host, "/api/me/password"}} {
				req, _ := http.NewRequestWithContext(t.Context(), "POST", plain.URL+tc.path, strings.NewReader("{}"))
				req.Host = tc.host
				req.Header.Set("Origin", tc.origin)
				req.Header.Set("X-Forwarded-Host", u.Host)
				req.Header.Set("Content-Type", "application/json")
				resp, err := browser.client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				resp.Body.Close()
				if resp.StatusCode != 403 {
					t.Fatalf("host/origin/CSRF gate returned %d", resp.StatusCode)
				}
			}
		})
	}

}
