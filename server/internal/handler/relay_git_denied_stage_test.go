package handler

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// captureRelayGitLog records the server's structured log while a refusal is
// answered, so tests can assert the stage is named and no credential leaks.
func captureRelayGitLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return &buf
}

func relayGitTestRequest(t *testing.T, taskID, connectionID, path, bearer string) *http.Request {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "https://multica.example.test/api/relay/git/"+taskID+"/"+connectionID+"/"+path+".git/info/refs?service=git-upload-pack", nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("taskID", taskID)
	route.URLParams.Add("connectionId", connectionID)
	route.URLParams.Add("*", path+".git/info/refs")
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route))
	if bearer != "" {
		r.Header.Set("Authorization", "Bearer "+bearer)
	}
	return r
}

func assertGitDenied(t *testing.T, w *httptest.ResponseRecorder, status int, stage string, logs *bytes.Buffer) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status = %d, want %d", w.Code, status)
	}
	if got := w.Header().Get(wire.GitDeniedStageHeader); got != stage {
		t.Fatalf("denied stage = %q, want %q", got, stage)
	}
	if got := w.Header().Get("WWW-Authenticate"); got != "" {
		t.Fatalf("WWW-Authenticate = %q, want no credential challenge", got)
	}
	if logs != nil {
		line := `"msg":"relay git denied","stage":"` + stage + `"`
		if !strings.Contains(logs.String(), line) {
			t.Fatalf("server log does not record %s: %s", line, logs.String())
		}
	}
}

// Every refusal of a task Git request names the step that refused it in the
// response header and the server log, so a bare 403 from git can be attributed
// to a credential, the task identity, the project repository, the code host or
// the relay (VTX-324).
func TestTaskRelayGitDeniedStages(t *testing.T) {
	if testPool == nil {
		t.Skip("database required")
	}
	ctx := t.Context()
	t.Setenv("JWT_SECRET", strings.Repeat("k", 40))
	ws := dbfx.Workspace(t, "Relay Git Stage", "rgs-"+uuid.NewString(), testutil.Cols{"repos": `[{"url":"https://git.example.test/team/repo.git","ref":"release"}]`})
	f := testutil.New(testPool, ws, dbfx.UserID)
	f.Member(t, ws, f.UserID, "owner")
	runtime := f.Runtime(t, "relay git stage")
	agent := f.Agent(t, "relay git stage", runtime)
	issue := f.Issue(t, "relay git stage issue", testutil.Cols{"assignee_type": "agent", "assignee_id": agent})
	id := f.Task(t, agent, testutil.Cols{"issue_id": issue, "originator_source": "direct_human", "trigger_evidence_kind": "issue_assignment", "trigger_evidence_ref_id": issue, "runtime_id": runtime, "originator_user_id": f.UserID, "initiator_user_id": f.UserID, "accountable_user_id": f.UserID, "status": "running", "dispatched_at": testutil.Raw("now()")})
	station := f.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": ws, "name": "offline"})
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := Handler{cfg: Config{PublicURL: "https://multica.example.test", VCSIntegrationEnabled: true}, DB: testPool, TxStarter: testPool, Queries: testHandler.Queries, Bus: testHandler.Bus, VCSSecretBox: box, RelaySessions: relay.NewSessions(testPool)}
	sealed, err := h.sealVCSSecret("fixture")
	if err != nil {
		t.Fatal(err)
	}
	conn := f.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "relay_id": station, "provider": "gitlab", "instance_url": "https://git.example.test", "auth_mode": "fixed", "access_token_encrypted": sealed, "webhook_secret_encrypted": "fixture", "account_login": "fixture", "connected_by_id": f.UserID})
	task, err := h.Queries.GetAgentTask(ctx, parseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	run, ok := h.relayTaskPrincipal(ctx, id)
	if !ok {
		t.Fatal("no live task principal")
	}
	project, err := h.currentGitProject(ctx, run, task)
	if err != nil {
		t.Fatal(err)
	}
	resp := AgentTaskResponse{WorkspaceID: ws}
	if err := h.addRelayGitForClaim(ctx, task, project, &resp); err != nil {
		t.Fatal(err)
	}
	endpoint := "https://multica.example.test/api/relay/git/" + id + "/" + conn + "/team/repo.git"
	token := resp.RelayGitTokens[endpoint]
	if token == "" {
		t.Fatal("missing task token")
	}
	resign := func(mutate func(*relayGitClaims)) string {
		t.Helper()
		key, err := relayGitKey()
		if err != nil {
			t.Fatal(err)
		}
		claims := relayGitClaims{}
		if _, err := jwt.ParseWithClaims(token, &claims, func(*jwt.Token) (any, error) { return key, nil }); err != nil {
			t.Fatal(err)
		}
		mutate(&claims)
		signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
		if err != nil {
			t.Fatal(err)
		}
		return signed
	}
	logs := captureRelayGitLog(t)
	call := func(path, bearer string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		h.TaskRelayGit(w, relayGitTestRequest(t, id, conn, path, bearer))
		return w
	}
	t.Run("credential", func(t *testing.T) {
		assertGitDenied(t, call("team/repo", ""), http.StatusForbidden, wire.GitDeniedCredential, logs)
	})
	t.Run("task identity", func(t *testing.T) {
		assertGitDenied(t, call("team/other", token), http.StatusForbidden, wire.GitDeniedTaskIdentity, logs)
	})
	t.Run("project repository", func(t *testing.T) {
		foreign := resign(func(c *relayGitClaims) { c.Project = uuid.NewString() })
		assertGitDenied(t, call("team/repo", foreign), http.StatusForbidden, wire.GitDeniedProjectRepo, logs)
	})
	t.Run("relay forward", func(t *testing.T) {
		assertGitDenied(t, call("team/repo", token), http.StatusBadGateway, wire.GitDeniedRelayForward, logs)
	})
	if strings.Contains(logs.String(), token) {
		t.Fatal("server log recorded the task token")
	}
}

// A direct code host's 401, 403, 404, 429 and failure each answer with the
// upstream permission stage; an upstream 401 is still a 403 with no
// credential challenge so no Git credential helper is invoked (VTX-108).
func TestDirectGitDeniedStageUpstream(t *testing.T) {
	var status atomic.Int32
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(int(status.Load()))
	}))
	defer upstream.Close()
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := Handler{VCSSecretBox: box}
	sealed, err := h.sealVCSSecret("fixture")
	if err != nil {
		t.Fatal(err)
	}
	conn := db.VcsConnection{ID: parseUUID(uuid.NewString()), Provider: "gitlab", InstanceUrl: upstream.URL, AuthMode: "fixed", AccessTokenEncrypted: sealed, AccountLogin: "fixture"}
	previous := directGitClient
	directGitClient = upstream.Client()
	t.Cleanup(func() { directGitClient = previous })
	logs := captureRelayGitLog(t)
	for _, tc := range []struct {
		upstream, want int
		stage          string
	}{
		{http.StatusUnauthorized, http.StatusForbidden, wire.GitDeniedUpstreamPermission},
		{http.StatusForbidden, http.StatusForbidden, wire.GitDeniedUpstreamPermission},
		{http.StatusNotFound, http.StatusNotFound, wire.GitDeniedUpstreamPermission},
		{http.StatusTooManyRequests, http.StatusTooManyRequests, wire.GitDeniedUpstreamPermission},
		{http.StatusInternalServerError, http.StatusBadGateway, wire.GitDeniedUpstreamPermission},
	} {
		status.Store(int32(tc.upstream))
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, "https://multica.example.test/api/relay/git/x/y/team/repo.git/info/refs?service=git-upload-pack", nil)
		h.serveDirectGit(w, r, conn, "", "discover_fetch", "team/repo", "application/x-git-upload-pack-advertisement")
		assertGitDenied(t, w, tc.want, tc.stage, logs)
	}
}

// A relay station's refusal is attributed to the code host when the station
// reports a permission denial and to the relay when it reports a forward
// failure; a station 401 is answered as a 403 without a credential challenge.
func TestRelayGitDeniedStageThroughStation(t *testing.T) {
	if testPool == nil {
		t.Skip("database required")
	}
	ctx := t.Context()
	ws := dbfx.Workspace(t, "Relay Git Station Stage", "rgss-"+uuid.NewString())
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := Handler{cfg: Config{PublicURL: "https://multica.example.test"}, DB: testPool, Queries: testHandler.Queries, VCSSecretBox: box, RelaySessions: relay.NewSessions(testPool)}
	sealed, err := h.sealVCSSecret("fixture")
	if err != nil {
		t.Fatal(err)
	}
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"workspace_id": ws, "id": uuid.NewString(), "name": "fixture", "credential_hash": "fixture", "platform": "linux"})
	t.Cleanup(func() { testPool.Exec(context.Background(), "DELETE FROM workspace_relay WHERE id=$1", station) })
	connID := dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "relay_id": station, "provider": "gitlab", "instance_url": "https://git.example.test", "auth_mode": "fixed", "access_token_encrypted": sealed, "webhook_secret_encrypted": "fixture", "account_login": "fixture"})
	t.Cleanup(func() { testPool.Exec(context.Background(), "DELETE FROM vcs_connection WHERE id=$1", connID) })
	conn, err := h.Queries.GetVCSConnectionByID(ctx, parseUUID(connID))
	if err != nil {
		t.Fatal(err)
	}
	calls := make(chan wire.Invoke, 1)
	sockets := http.NewServeMux()
	sockets.HandleFunc("/connect/{station}", func(w http.ResponseWriter, r *http.Request) {
		h.RelaySessions.Connect(w, r, parseUUID(ws), parseUUID(r.PathValue("station")), "fixture")
	})
	sockets.HandleFunc("/call/{station}/{id}", func(w http.ResponseWriter, r *http.Request) {
		h.RelaySessions.AcceptCall(w, r, parseUUID(ws), parseUUID(r.PathValue("station")), r.PathValue("id"))
	})
	s := httptest.NewTLSServer(sockets)
	t.Cleanup(s.Close)
	dial := func(path string) *websocket.Conn {
		t.Helper()
		d := websocket.Dialer{TLSClientConfig: s.Client().Transport.(*http.Transport).TLSClientConfig}
		c, _, err := d.DialContext(ctx, "wss"+strings.TrimPrefix(s.URL, "https")+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	stationConn := dial("/connect/" + station)
	defer stationConn.Close()
	go func() {
		for {
			var inv wire.Invoke
			if stationConn.ReadJSON(&inv) != nil {
				return
			}
			select {
			case calls <- inv:
			case <-ctx.Done():
				return
			}
		}
	}()
	for dbfx.Count(t, `SELECT count(*) FROM workspace_relay WHERE id=$1 AND session_id IS NOT NULL`, station) == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	logs := captureRelayGitLog(t)
	for _, tc := range []struct {
		name          string
		station, want int
		stage         string
	}{
		{"upstream unauthorized", http.StatusUnauthorized, http.StatusForbidden, wire.GitDeniedUpstreamPermission},
		{"upstream forbidden", http.StatusForbidden, http.StatusForbidden, wire.GitDeniedUpstreamPermission},
		{"relay unavailable", http.StatusBadGateway, http.StatusBadGateway, wire.GitDeniedRelayForward},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			done := make(chan struct{})
			go func() {
				defer close(done)
				r := httptest.NewRequest(http.MethodGet, "https://multica.example.test/api/relay/git/x/y/team/repo.git/info/refs?service=git-upload-pack", nil)
				h.serveRelayGit(w, r, conn, "", "discover_fetch", "team/repo", "application/x-git-upload-pack-advertisement", nil)
			}()
			inv := <-calls
			c := dial("/call/" + station + "/" + inv.ID)
			var meta wire.Request
			if c.ReadJSON(&meta) != nil || meta.Operation != "discover_fetch" || meta.Repository != "team/repo" {
				t.Fatal("unexpected relay binding")
			}
			for {
				typ, _, err := c.ReadMessage()
				if err != nil {
					t.Fatal(err)
				}
				if typ == websocket.TextMessage {
					break
				}
			}
			if err := c.WriteJSON(wire.Response{Type: "response", Status: tc.station, ContentType: "application/json"}); err != nil {
				t.Fatal(err)
			}
			_ = c.WriteMessage(websocket.BinaryMessage, []byte("{}"))
			_ = c.WriteJSON(wire.End{Type: "end"})
			c.Close()
			<-done
			assertGitDenied(t, w, tc.want, tc.stage, logs)
		})
	}
}
