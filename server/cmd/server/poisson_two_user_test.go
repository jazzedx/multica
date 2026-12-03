//go:build poisson_integration

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/internal/personalroute"
	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func poissonKey() string {
	var key [32]byte
	rand.Read(key[:])
	return hex.EncodeToString(key[:])
}

type poissonEndpoint struct {
	URL     string
	Headers map[string]string
}

func poissonSocket(t *testing.T, server *httptest.Server, route *personalroute.Route, authorization string, ids ...string) *websocket.Conn {
	t.Helper()
	dialer := websocket.Dialer{TLSClientConfig: server.Client().Transport.(*http.Transport).TLSClientConfig}
	address := "wss" + strings.TrimPrefix(server.URL, "https") + "/api/daemon/ws?runtime_ids=" + strings.Join(ids, ",")
	headers := http.Header{"Authorization": {authorization}}
	if route != nil {
		headers.Set("X-Client-Capabilities", personalroute.Capability)
	}
	ws, upgrade, err := dialer.DialContext(t.Context(), address, headers)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.Close() })
	challenge := upgrade.Header.Get(personalroute.ChallengeHeader)
	if route != nil && slices.Contains(ids, route.RuntimeID) {
		proof, err := route.Seal(personalroute.Proof, challenge, nil)
		if err != nil {
			t.Fatal("missing or invalid host challenge")
		}
		if err := ws.WriteMessage(websocket.TextMessage, proof); err != nil {
			t.Fatal(err)
		}
	} else if challenge != "" {
		t.Fatal("ineligible socket received a host challenge")
	}
	return ws
}

func poissonClaim(t *testing.T, ws *websocket.Conn, daemonID, runtimeID, taskID string) poissonEndpoint {
	t.Helper()
	if err := ws.SetReadDeadline(time.Now().Add(10 * time.Second)); err != nil {
		t.Fatal(err)
	}
	err := ws.WriteJSON(map[string]any{"type": protocol.EventDaemonRPCRequest, "payload": map[string]any{
		"request_id": taskID, "method": "tasks.claim", "timeout_ms": 5000,
		"body": map[string]any{"daemon_id": daemonID, "runtime_ids": []string{runtimeID}, "max_tasks": 1},
	}})
	if err != nil {
		t.Fatal(err)
	}
	for {
		var msg protocol.Message
		if err := ws.ReadJSON(&msg); err != nil {
			t.Fatal(err)
		}
		if msg.Type != protocol.EventDaemonRPCResponse {
			continue
		}
		var rpc protocol.RPCResponsePayload
		if err := json.Unmarshal(msg.Payload, &rpc); err != nil {
			t.Fatal(err)
		}
		if rpc.RequestID != taskID || rpc.Status != http.StatusOK {
			t.Fatalf("unexpected claim response, status %d", rpc.Status)
		}
		var batch struct {
			Tasks []struct {
				ID    string
				Agent struct {
					MCP struct {
						Servers map[string]poissonEndpoint `json:"mcpServers"`
					} `json:"mcp_config"`
				}
			}
		}
		if err := json.Unmarshal(rpc.Body, &batch); err != nil {
			t.Fatal(err)
		}
		if len(batch.Tasks) != 1 || batch.Tasks[0].ID != taskID {
			t.Fatal("daemon did not claim the submitted task")
		}
		return batch.Tasks[0].Agent.MCP.Servers["poisson-services"]
	}
}

type poissonClient struct {
	client *http.Client
	origin string
}

func (p poissonClient) request(t *testing.T, method, path, workspace, authorization string, body any, status int, dst any) []*http.Cookie {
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
	return res.Cookies()
}

func checkPasswordCookies(t *testing.T, cookies []*http.Cookie, secure bool) {
	t.Helper()
	seen := map[string]bool{}
	for _, c := range cookies {
		switch c.Name {
		case auth.AuthCookieName, auth.CSRFCookieName, auth.SessionCSRFCookieName:
			seen[c.Name] = true
			if c.HttpOnly != (c.Name == auth.AuthCookieName) || c.Domain != "" || c.Secure != secure || c.SameSite != http.SameSiteStrictMode {
				t.Fatalf("wrong %s cookie attributes", c.Name)
			}
		}
	}
	if len(seen) != 3 {
		t.Fatal("missing auth or CSRF cookie")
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
	var ordinary poissonClient
	if mode == "password" {
		plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { router.ServeHTTP(w, r) }))
		defer plain.Close()
		jar, _ := cookiejar.New(nil)
		ordinary = poissonClient{&http.Client{Jar: jar}, strings.Replace(plain.URL, "127.0.0.1", "localhost", 1)}
		t.Setenv("MULTICA_HTTP_PASSWORD_ORIGIN", ordinary.origin)
		t.Setenv("MULTICA_ALLOW_HTTP_PASSWORD_LOGIN", "true")
		t.Setenv("CORS_ALLOWED_ORIGINS", server.URL+","+ordinary.origin)
	}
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
	type message struct{ email, code string }
	mail := make(chan message, 2)
	email := service.NewEmailService()
	email.SetVerificationCodeSender(func(to, code string) error { mail <- message{to, code}; return nil })
	hub := realtime.NewHub()
	go hub.Run()
	var firstHandler *handler.Handler
	router, firstHandler = NewRouterWithOptions(pool, hub, events.New(), analytics.NoopClient{}, nil, RouterOptions{EmailService: email})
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
			f.Exec(t, `UPDATE user_password SET activation_expires_at = now() - interval '1 minute' WHERE user_id = $1`, id)
			browser.request(t, "POST", "/auth/password/activate", "", "", activationBody, 401, nil)
			reissued := filepath.Join(dir, "reissued")
			enroll(reissued, true)
			browser.request(t, "POST", "/auth/password/activate", "", "", activationBody, 401, nil)
			raw, err = os.ReadFile(reissued)
			if err != nil {
				t.Fatal(err)
			}
			activationBody["activation"] = strings.TrimSpace(string(raw))
			if name == "bob" {
				ordinary.request(t, "POST", "/auth/password/activate", "", "", activationBody, 204, nil)
				checkPasswordCookies(t, ordinary.request(t, "POST", "/auth/password/login", "", "", credentials, 200, nil), false)
				ordinary.request(t, "GET", "/api/me", "", "", nil, 200, nil)
				ordinary.request(t, "GET", settings, "", "", nil, 503, nil)
				ordinary.request(t, "PUT", settings, "", "", map[string]string{"username": name, "password": "fixture-" + name}, 503, nil)
				u, _ := url.Parse(ordinary.origin)
				for _, c := range ordinary.client.Jar.Cookies(u) {
					if c.Name == auth.AuthCookieName {
						claims, err := auth.ParseSessionToken(c.Value)
						if err != nil || claims[auth.VerifiedLoginClaim] != nil {
							t.Fatal("ordinary session must not carry verified login")
						}
					}
				}
			} else {
				browser.request(t, "POST", "/auth/password/activate", "", "", activationBody, 204, nil)
			}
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
			checkPasswordCookies(t, browser.request(t, "POST", "/auth/password/login", "", "", credentials, 200, &logged), true)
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
	type target struct{ runtime, agent, workspace, daemon string }
	var daemonPAT struct{ Token string }
	alice.browser.request(t, "POST", "/api/tokens", "", "", map[string]string{"name": "personal daemon"}, 201, &daemonPAT)
	daemonAuth := "Bearer " + daemonPAT.Token
	setup := func(ws, daemonID string) target {
		fx := testutil.New(pool, ws, alice.id)
		var registered struct{ Runtimes []struct{ ID string } }
		api.request(t, "POST", "/api/daemon/register", "", daemonAuth, map[string]any{"workspace_id": ws, "daemon_id": daemonID, "device_name": "Private daemon", "runtimes": []map[string]string{{"name": "codex", "type": "codex", "status": "online"}}}, 200, &registered)
		if len(registered.Runtimes) != 1 || registered.Runtimes[0].ID == "" {
			t.Fatal("missing runtime registration")
		}
		rt := registered.Runtimes[0].ID
		ag := fx.Agent(t, "Chat agent "+daemonID, rt, testutil.Cols{"visibility": "workspace", "permission_mode": "public_to", "max_concurrent_tasks": 3})
		fx.Exec(t, `INSERT INTO agent_invocation_target (agent_id,target_type,target_id) VALUES ($1,'workspace',$2)`, ag, ws)
		return target{rt, ag, ws, daemonID}
	}
	claim := func(ws *websocket.Conn, user member, dst target) poissonEndpoint {
		t.Helper()
		var session struct{ ID string }
		user.browser.request(t, "POST", "/api/chat/sessions", dst.workspace, "", map[string]string{"agent_id": dst.agent}, 201, &session)
		var sent struct {
			TaskID string `json:"task_id"`
		}
		user.browser.request(t, "POST", "/api/chat/sessions/"+session.ID+"/messages", dst.workspace, "", map[string]string{"content": "Show my tasks"}, 201, &sent)
		return poissonClaim(t, ws, dst.daemon, dst.runtime, sent.TaskID)
	}
	sharedAgent, secondAgent := setup(shared, "fixture-claim"), setup(second, "fixture-claim")
	if sharedAgent.runtime == secondAgent.runtime {
		t.Fatal("registrations must be distinct")
	}
	otherDaemon := setup(second, "another-daemon")
	t.Setenv("MULTICA_POISSON_SYNC_AGENT_ID", sharedAgent.agent)
	python := os.Getenv("POISSON_TEST_PYTHON")
	if python == "" {
		python = "python3"
	}
	var accountReads atomic.Int32
	h := firstHandler
	get := func(ctx context.Context, user string) (string, string, error) {
		accountReads.Add(1)
		return h.PoissonAccounts.Get(ctx, user)
	}
	keyFile := filepath.Join(t.TempDir(), "host-key")
	if err := os.WriteFile(keyFile, []byte(poissonKey()), 0600); err != nil {
		t.Fatal(err)
	}
	route, err := personalroute.Load(sharedAgent.runtime, keyFile)
	if err != nil {
		t.Fatal(err)
	}
	h.DaemonHub.ConfigurePersonalRoute(route)
	if err := h.ConfigurePoissonRuntimeQuery(server.URL, route.RuntimeID, []byte(poissonKey()), get, h.DaemonHub.DispatchPersonalQuery); err != nil {
		t.Fatal(err)
	}
	bob.browser.request(t, "POST", "/api/chat/sessions", second, "", map[string]string{"agent_id": secondAgent.agent}, 404, nil)
	assertNoGrant := func(ws *websocket.Conn, dst target) {
		t.Helper()
		ep := claim(ws, alice, dst)
		if ep.URL != "" || len(ep.Headers) != 0 || accountReads.Load() != 0 {
			t.Fatal("unauthorized claim received a grant or read an account")
		}
	}
	unproved := poissonSocket(t, server, nil, daemonAuth, sharedAgent.runtime, secondAgent.runtime)
	assertNoGrant(unproved, secondAgent)
	pinOnly := poissonSocket(t, server, route, daemonAuth, sharedAgent.runtime)
	assertNoGrant(pinOnly, secondAgent)
	pinOnly.Close()
	socket := poissonSocket(t, server, route, daemonAuth, sharedAgent.runtime, secondAgent.runtime, otherDaemon.runtime)
	assertNoGrant(socket, otherDaemon)
	a, b := claim(socket, alice, sharedAgent), claim(socket, bob, sharedAgent)
	a2 := claim(socket, alice, secondAgent)
	if err := socket.SetReadDeadline(time.Time{}); err != nil {
		t.Fatal(err)
	}
	// This peer represents the enrolled host. Only it decrypts the real hub
	// dispatch and runs the isolated helper with fixture upstream responses.
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			var msg protocol.Message
			if socket.ReadJSON(&msg) != nil {
				return
			}
			if msg.Type != personalroute.Request {
				continue
			}
			var frame personalroute.Frame
			if json.Unmarshal(msg.Payload, &frame) != nil {
				return
			}
			payload, err := route.Open(personalroute.Request, frame)
			if err != nil {
				return
			}
			cmd := exec.CommandContext(t.Context(), python, "-I", "-B", "testdata/poisson_test_helper.py")
			cmd.Stdin = bytes.NewReader(payload)
			out, err := cmd.Output()
			if err != nil {
				return
			}
			reply, err := route.Seal(personalroute.Response, frame.ID, out)
			if err != nil || socket.WriteMessage(websocket.TextMessage, reply) != nil {
				return
			}
		}
	}()
	defer func() { socket.Close(); <-done }()
	type rpcReply struct {
		Error  *struct{ Code int }
		Result *struct {
			IsError bool
			Content []struct{ Text string }
		}
	}
	tool := func(ep poissonEndpoint, name string, args map[string]any) rpcReply {
		t.Helper()
		var reply rpcReply
		if ep.URL != server.URL+"/api/poisson/mcp" {
			t.Fatal("unexpected task MCP endpoint")
		}
		if !strings.HasPrefix(ep.Headers["Authorization"], "Bearer ") {
			t.Fatal("missing task authorization")
		}
		api.request(t, "POST", "/api/poisson/mcp", "", ep.Headers["Authorization"], map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}}, 200, &reply)
		return reply
	}
	query := func(ep poissonEndpoint, args map[string]any) rpcReply { return tool(ep, "ones_search_tasks", args) }
	syncArgs := map[string]any{"component": "ps-vertex-webs", "pr": "7", "before": strings.Repeat("b", 40), "merge": strings.Repeat("c", 40), "ticket": "VERT-7", "reviewers": "reviewer", "test_evidence": "fixture"}
	for _, call := range []struct {
		ep   poissonEndpoint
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
	mine := map[string]any{"mine": true}
	expect := func(ep poissonEndpoint, name string) {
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
	// An RPC response on the unproved subscriber follows any earlier frames in
	// its send queue. Check that the personal queries reached only the proved peer.
	if err := unproved.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := unproved.WriteJSON(map[string]any{"type": protocol.EventDaemonRPCRequest, "payload": map[string]string{"request_id": "barrier", "method": "unknown"}}); err != nil {
		t.Fatal(err)
	}
	for {
		var msg protocol.Message
		if err := unproved.ReadJSON(&msg); err != nil {
			t.Fatal(err)
		}
		if msg.Type == personalroute.Request {
			t.Fatal("unproved subscriber received a personal frame")
		}
		if msg.Type == protocol.EventDaemonRPCResponse {
			break
		}
	}
	unproved.Close()
	assertRevoked := func() {
		t.Helper()
		before := accountReads.Load()
		api.request(t, "POST", "/api/poisson/mcp", "", a2.Headers["Authorization"], map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": "ones_search_tasks", "arguments": mine}}, 403, nil)
		if accountReads.Load() != before {
			t.Fatal("revoked registration read an account")
		}
	}
	f.Exec(t, `UPDATE agent_runtime SET owner_id=$2 WHERE id=$1`, sharedAgent.runtime, bob.id)
	assertRevoked()
	f.Exec(t, `UPDATE agent_runtime SET owner_id=$2 WHERE id=$1`, sharedAgent.runtime, alice.id)
	f.Exec(t, `UPDATE agent_runtime SET daemon_id='different-registration' WHERE id IN ($1,$2)`, secondAgent.runtime, sharedAgent.runtime)
	assertRevoked()
	f.Exec(t, `UPDATE agent_runtime SET daemon_id='fixture-claim' WHERE id IN ($1,$2)`, secondAgent.runtime, sharedAgent.runtime)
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
	for _, ep := range []poissonEndpoint{a, a2} {
		reply := query(ep, mine)
		if reply.Error != nil || reply.Result == nil || !reply.Result.IsError || len(reply.Result.Content) != 1 || !strings.Contains(reply.Result.Content[0].Text, "Personal account unavailable") {
			t.Fatal("deleted account remained available to an existing chat")
		}
	}
	expect(b, "bob")
	if mode == "password" {
		t.Run("http opt-in", func(t *testing.T) {
			t.Setenv("MULTICA_HTTP_PASSWORD_ORIGIN", "")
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
