package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestRelaySampleMissingContainers(t *testing.T) {
	pipe := parseUUID(uuid.NewString())
	direct := savedServer{}
	direct.Protocol = "ssh"
	oldStation := savedServer{serverSummary: serverSummary{RelayID: pipe}}
	oldStation.Protocol = "ssh"
	newStationSample := serverconn.Sample{Status: "available", Containers: []serverconn.Container{}}
	oldStationSample := serverconn.Sample{Status: "available"}
	for _, tc := range []struct {
		name   string
		server savedServer
		sample serverconn.Sample
		want   bool
	}{
		{"outdated station sample", oldStation, oldStationSample, true},
		{"station reports containers", oldStation, newStationSample, false},
		{"direct route", direct, oldStationSample, false},
		{"failed sample", oldStation, serverconn.Sample{Status: "unavailable"}, false},
	} {
		if got := relaySampleMissingContainers(tc.server, tc.sample); got != tc.want {
			t.Fatalf("%s: got %v want %v", tc.name, got, tc.want)
		}
	}
	// SFTP samples report file transfer only and never carry containers.
	sftp := savedServer{serverSummary: serverSummary{RelayID: pipe}}
	sftp.Protocol = "sftp"
	if relaySampleMissingContainers(sftp, oldStationSample) {
		t.Fatal("sftp route must not run a container command")
	}
}

func TestApplyRelayContainers(t *testing.T) {
	sample := serverconn.Sample{Status: "available"}
	applyRelayContainers(&sample, serverconn.ExecResult{Stdout: "a1b2c3d4e5f6|api|registry.example/api:1.4|Up 2 hours\n"})
	if !sample.ContainersAvailable || len(sample.Containers) != 1 || sample.Containers[0].Name != "api" {
		t.Fatalf("containers not merged: %+v", sample)
	}
	missing := serverconn.Sample{Status: "available"}
	applyRelayContainers(&missing, serverconn.ExecResult{ExitCode: 127, Stderr: "docker: command not found"})
	if missing.ContainersAvailable || missing.Containers == nil || len(missing.Containers) != 0 {
		t.Fatalf("missing docker must stay a known empty list: %+v", missing)
	}
}

// A station built before container sampling omits the containers field. The
// server must read containers from the same host so a relay route reports what
// a direct route does.
func TestWorkspaceServerRelaySampleCollectsContainersForOutdatedStation(t *testing.T) {
	ctx := t.Context()
	station := uuid.NewString()
	wsID, id := parseUUID(testWorkspaceID), parseUUID(station)
	dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": station, "workspace_id": testWorkspaceID, "name": "fixture", "platform": "linux", "credential_hash": "fixture"})
	sessions := relay.NewSessions(testPool)
	box, err := secretbox.New(bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{DB: testPool, Queries: testHandler.Queries, VCSSecretBox: box, RelaySessions: sessions}
	router := chi.NewRouter()
	router.Get("/control", func(w http.ResponseWriter, r *http.Request) { sessions.Connect(w, r, wsID, id, "fixture") })
	router.Get("/call/{id}", func(w http.ResponseWriter, r *http.Request) {
		sessions.AcceptCall(w, r, wsID, id, chi.URLParam(r, "id"))
	})
	router.Route("/workspaces/{id}/servers", func(r chi.Router) {
		r.Post("/test", h.TestWorkspaceServer)
		r.Post("/", h.SaveWorkspaceServer)
		r.Get("/{serverId}/sample", h.SampleWorkspaceServer)
	})
	peer := httptest.NewServer(router)
	defer peer.Close()
	baseURL := "ws" + strings.TrimPrefix(peer.URL, "http")
	control, _, err := websocket.DefaultDialer.Dial(baseURL+"/control", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer control.Close()
	for deadline := time.Now().Add(time.Second); ; {
		var active bool
		if err := testPool.QueryRow(ctx, "SELECT session_id IS NOT NULL FROM workspace_relay WHERE id=$1", id).Scan(&active); err != nil {
			t.Fatal(err)
		}
		if active {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("relay did not connect")
		}
		time.Sleep(time.Millisecond)
	}
	const credential = "container regression secret"
	var mu sync.Mutex
	commands := map[string]string{}
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			var inv wire.Invoke
			control.SetReadDeadline(time.Now().Add(10 * time.Second))
			if err := control.ReadJSON(&inv); err != nil {
				return
			}
			if inv.Kind != "server" {
				t.Error("invalid invitation kind")
				return
			}
			c, _, err := websocket.DefaultDialer.Dial(baseURL+"/call/"+inv.ID, nil)
			if err != nil {
				t.Error(err)
				return
			}
			c.SetReadDeadline(time.Now().Add(5 * time.Second))
			var meta wire.Request
			if c.ReadJSON(&meta) != nil || !meta.ValidServerCall() {
				c.Close()
				t.Error("invalid request")
				return
			}
			var raw bytes.Buffer
			for int64(raw.Len()) < meta.ContentLength {
				k, b, e := c.ReadMessage()
				if e != nil || k != websocket.BinaryMessage {
					c.Close()
					t.Error("invalid body")
					return
				}
				raw.Write(b)
			}
			var end wire.End
			var body serverconn.RelayCall
			if c.ReadJSON(&end) != nil || end.Type != "end" || json.Unmarshal(raw.Bytes(), &body) != nil || body.Secret != credential {
				c.Close()
				t.Error("invalid fixed target or secret")
				return
			}
			var result any
			status := 200
			switch inv.Operation {
			case "test":
				result = map[string]string{"status": "connected"}
			case "sample":
				// The shape a station built before container sampling sends:
				// no containers field at all.
				result = map[string]any{
					"status":             "available",
					"sampled_at":         time.Now().UTC(),
					"cpu_percent":        1.5,
					"services_available": true,
					"ports_available":    true,
				}
			case "exec":
				mu.Lock()
				commands["exec"] = body.Command
				mu.Unlock()
				result = serverconn.ExecResult{Stdout: "6f21c5db85bd|multica-backend-1|ghcr.io/multica-ai/multica-backend:latest|Up 25 minutes\n8477cb1cfd0b|gitea-gitea-1|gitea/gitea:28.4.0|Up 18 hours (healthy)\n"}
			default:
				status = 400
			}
			if err := c.WriteJSON(wire.Response{Type: "response", Status: status, ContentType: "application/json"}); err != nil {
				c.Close()
				t.Error(err)
				return
			}
			b, _ := json.Marshal(result)
			if c.WriteMessage(websocket.BinaryMessage, b) != nil || c.WriteJSON(wire.End{Type: "end"}) != nil {
				c.Close()
				t.Error("failed to send result")
				return
			}
			c.Close()
			select {
			case <-stop:
				return
			default:
			}
		}
	}()
	defer func() { close(stop); control.Close(); <-done }()

	root := "/workspaces/" + testWorkspaceID + "/servers"
	call := func(method, path string, in any, status int) []byte {
		t.Helper()
		r := newRequest(method, root+path, in)
		r.Header.Set("X-User-ID", testUserID)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status || bytes.Contains(w.Body.Bytes(), []byte(credential)) {
			t.Fatalf("%s %s: status %d, expected %d: %s", method, path, w.Code, status, w.Body.String())
		}
		return w.Body.Bytes()
	}
	cfg := map[string]any{"name": "agent-07", "protocol": "ssh", "host": "relay.example", "port": 22, "username": "root", "auth_type": "password", "secret": credential, "relay_id": station, "host_fingerprint": "SHA256:" + strings.Repeat("A", 43)}
	out := call("POST", "/", cfg, 201)
	var summary serverSummary
	if json.Unmarshal(out, &summary) != nil || summary.ID == "" {
		t.Fatal("binding missing in response")
	}
	t.Cleanup(func() { testPool.Exec(context.Background(), "DELETE FROM workspace_server WHERE id=$1", summary.ID) })
	out = call("GET", "/"+summary.ID+"/sample", nil, 200)
	var sample serverconn.Sample
	if err := json.Unmarshal(out, &sample); err != nil {
		t.Fatal(err)
	}
	if !sample.ContainersAvailable || len(sample.Containers) != 2 || sample.Containers[0].Name != "multica-backend-1" || sample.Containers[0].State != "running" || sample.Containers[1].State != "running" {
		t.Fatalf("relay sample lost containers: %+v", sample)
	}
	mu.Lock()
	command := commands["exec"]
	mu.Unlock()
	if !strings.Contains(command, "docker ps -a") {
		t.Fatalf("container command not used: %q", command)
	}
}
