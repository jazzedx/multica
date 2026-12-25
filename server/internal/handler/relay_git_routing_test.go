package handler

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/pullrequest"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestGitRelayRouting(t *testing.T) {
	const target = "https://git.example.test"
	const origin = "https://app.example.test"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("JWT_SECRET", strings.Repeat("s", 40))
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	ws := dbfx.Workspace(t, "Git fallback", "git-fallback-"+uuid.NewString())
	user := dbfx.User(t, "Reader", "relay-git-reader@example.test")
	dbfx.Member(t, ws, user, "member")
	h := &Handler{DB: testPool, Queries: testHandler.Queries, RelaySessions: relay.NewSessions(testPool), PoissonAccounts: poissonaccount.FromEnv(testPool, origin, origin)}
	if err := h.PoissonAccounts.Set(t.Context(), user, "reader", "fixture"); err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, "DELETE FROM user_poisson_account WHERE user_id=$1", user)
	dbfx.Cleanup(t, "DELETE FROM user_poisson_service_token WHERE user_id=$1", user)

	type invocation struct {
		station string
		call    wire.Invoke
	}
	calls := make(chan invocation, 2)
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
		c, _, err := d.DialContext(t.Context(), "wss"+strings.TrimPrefix(s.URL, "https")+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	connect := func(name string) string {
		t.Helper()
		station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"workspace_id": ws, "id": uuid.NewString(), "name": name, "credential_hash": "fixture", "platform": "linux"})
		if err := h.PoissonAccounts.SetToken(t.Context(), user, "gitlab:"+station+":"+target, "reader", "fixture-"+station); err != nil {
			t.Fatal(err)
		}
		c := dial("/connect/" + station)
		t.Cleanup(func() { c.Close() })
		go func() {
			for {
				var inv wire.Invoke
				if c.ReadJSON(&inv) != nil {
					return
				}
				select {
				case calls <- invocation{station, inv}:
				case <-t.Context().Done():
					return
				}
			}
		}()
		for dbfx.Count(t, `SELECT count(*) FROM workspace_relay WHERE id=$1 AND session_id IS NOT NULL`, station) == 0 {
			time.Sleep(5 * time.Millisecond)
		}
		return station
	}
	primary, backup := connect("primary"), connect("backup")
	dbfx.Cleanup(t, "DELETE FROM workspace_relay_pool WHERE workspace_id=$1", ws)
	dbfx.Exec(t, "INSERT INTO workspace_relay_pool (workspace_id, primary_relay_id, backup_relay_ids) VALUES ($1,$2,ARRAY[$3::uuid])", ws, primary, backup)
	id := dbfx.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": ws, "relay_id": primary, "connection_mode": "relay",
		"provider": "gitlab", "instance_url": target, "auth_mode": "personal", "access_token_encrypted": "",
		"webhook_secret_encrypted": "fixture", "account_login": "", "connected_by_id": user,
	})
	conn, err := h.Queries.GetVCSConnectionByID(t.Context(), parseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	domain := relay.Auth{Mode: "personal", Username: "reader", Secret: "fixture"}

	// A replay, if authorized, must land on the other station with the
	// same payload and its own cache. One response per allowed attempt.
	run := func(fn http.HandlerFunc, mode string, want int, statuses ...int) {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, origin, strings.NewReader("pack"))
		done := make(chan struct{})
		go func() { defer close(done); fn(w, req) }()
		var stations []string
		var firstBody string
		for {
			select {
			case <-done:
				if len(stations) != len(statuses) || w.Code != want {
					t.Fatalf("got %d attempts, HTTP %d", len(stations), w.Code)
				}
				return
			case inv := <-calls:
				if len(stations) >= len(statuses) || len(stations) > 0 && stations[0] == inv.station {
					t.Fatal("unexpected retry")
				}
				stations = append(stations, inv.station)
				c := dial("/call/" + inv.station + "/" + inv.call.ID)
				var meta wire.Request
				if c.ReadJSON(&meta) != nil || meta.Target != target || meta.ResourceID != id || meta.Auth.Mode != mode {
					t.Fatal("unexpected relay binding")
				}
				if mode == "personal" && meta.Auth.Token != "fixture-"+inv.station {
					t.Fatal("wrong station token")
				}
				if mode == "token" && (meta.Auth.Secret != "board" || meta.Auth.Token != "") {
					t.Fatal("wrong board token")
				}
				var body strings.Builder
				for {
					typ, p, err := c.ReadMessage()
					if err != nil {
						t.Fatal(err)
					}
					if typ == websocket.TextMessage {
						break
					}
					body.Write(p)
				}
				if len(stations) == 1 {
					firstBody = body.String()
				} else if body.String() != firstBody {
					t.Fatal("replayed body changed")
				}
				media := "application/json"
				if meta.Operation == "fetch" {
					media = "application/x-git-upload-pack-result"
				}
				if err := c.WriteJSON(wire.Response{Type: "response", Status: statuses[len(stations)-1], ContentType: media}); err != nil {
					t.Fatal(err)
				}
				_ = c.WriteMessage(websocket.BinaryMessage, []byte("{}"))
				_ = c.WriteJSON(wire.End{Type: "end"})
				c.Close()
			}
		}
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", fmt.Sprintf(`{"*":[%q]}`, target))
	api := func(method string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			h.relayCodeHostAPI(w, r, conn, gitRelayCall{user: user}, domain, pullrequest.APIRequest{Method: method, Path: "projects"})
		}
	}
	run(api("GET"), "personal", 200, 502, 200)
	run(api("GET"), "personal", 403, 403)
	run(api("POST"), "personal", 502, 502)
	run(func(w http.ResponseWriter, r *http.Request) {
		h.relayPullRequest(w, r, conn, gitRelayCall{user: user}, "group/repo", domain, pullrequest.Request{Action: "merge", Number: 1})
	}, "personal", 502, 502)
	run(func(w http.ResponseWriter, r *http.Request) {
		h.serveRelayGit(w, r, conn, user, "push", "group/repo", "application/x-git-receive-pack-result", nil)
	}, "personal", 502, 502)
	fetch := func(authorized bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			h.serveRelayGit(w, r, conn, user, "fetch", "group/repo", "application/x-git-upload-pack-result", func(context.Context) bool { return authorized })
		}
	}
	run(fetch(true), "personal", 200, 504, 200)
	run(fetch(false), "personal", 403, 504)
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", fmt.Sprintf(`{%q:[%q]}`, primary, target))
	run(api("GET"), "personal", 502, 502)
	board := func(w http.ResponseWriter, r *http.Request) {
		c, err := h.activityRelayClient(r.Context(), repositorySource{relayConnection: &conn, relayMember: user, boardToken: "board", Name: "group/repo"})
		if err != nil {
			w.WriteHeader(500)
			return
		}
		res, err := c.ReadProject(r.Context(), "/repository/commits/"+strings.Repeat("c", 40)+"?stat=true")
		if err != nil {
			w.WriteHeader(502)
			return
		}
		defer res.Body.Close()
		if _, err = io.Copy(w, res.Body); err != nil {
			w.WriteHeader(500)
		}
	}
	run(board, "token", 200, 504, 200)
	dbfx.Exec(t, "UPDATE workspace_relay SET session_id=NULL WHERE id=$1", primary)
	run(board, "token", 200, 200)
	run(api("GET"), "personal", 502)
	run(func(w http.ResponseWriter, r *http.Request) {
		if _, err := h.codeHostTokenLogin(r.Context(), conn, "member-token"); err != nil {
			w.WriteHeader(http.StatusBadGateway)
		}
	}, "token", 502)

	// A replacement board token validates through the workspace relay pool:
	// with the bound primary offline, the approved backup performs the check.
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", fmt.Sprintf(`{"*":[%q]}`, target))
	h.cfg.VCSIntegrationEnabled = true
	h.VCSSecretBox, err = secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Put("/workspaces/{id}/vcs/{connectionId}", h.SetVCSBoardToken)
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		router.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodPut, origin+"/workspaces/"+ws+"/vcs/"+id, strings.NewReader(`{"token":"replacement"}`)))
	}()
	select {
	case inv := <-calls:
		if inv.station != backup {
			t.Fatalf("board token validation used %s", inv.station)
		}
		c := dial("/call/" + inv.station + "/" + inv.call.ID)
		var meta wire.Request
		if c.ReadJSON(&meta) != nil || meta.Operation != "whoami" || meta.Auth.Mode != "token" || meta.Auth.Secret != "replacement" {
			t.Fatal("unexpected board token validation request")
		}
		var end wire.End
		if c.ReadJSON(&end) != nil || end.Type != "end" {
			t.Fatal("missing relay end frame")
		}
		if err := c.WriteJSON(wire.Response{Type: "response", Status: http.StatusOK, ContentType: "application/json"}); err != nil {
			t.Fatal(err)
		}
		if err := c.WriteMessage(websocket.BinaryMessage, []byte(`{"username":"reader"}`)); err != nil {
			t.Fatal(err)
		}
		if err := c.WriteJSON(wire.End{Type: "end"}); err != nil {
			t.Fatal(err)
		}
		c.Close()
	case <-done:
		t.Fatal("board token validation skipped the relay pool")
	}
	<-done
	if w.Code != http.StatusOK {
		t.Fatalf("replacement board token: %d %s", w.Code, w.Body.String())
	}
}
