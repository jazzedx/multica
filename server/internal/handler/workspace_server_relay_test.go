package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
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

func TestWorkspaceServerRelayLifecycle(t *testing.T) {
	ctx := t.Context()
	station := uuid.NewString()
	wsID, id := parseUUID(testWorkspaceID), parseUUID(station)
	dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": station, "workspace_id": testWorkspaceID, "name": "fixture", "platform": "linux", "credential_hash": "fixture"})
	sessions := relay.NewSessions(testPool)
	box, err := secretbox.New(bytes.Repeat([]byte{6}, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{DB: testPool, TxStarter: testPool, Queries: testHandler.Queries, VCSSecretBox: box, RelaySessions: sessions}
	router := chi.NewRouter()
	router.Get("/control", func(w http.ResponseWriter, r *http.Request) { sessions.Connect(w, r, wsID, id, "fixture") })
	router.Get("/call/{id}", func(w http.ResponseWriter, r *http.Request) {
		sessions.AcceptCall(w, r, wsID, id, chi.URLParam(r, "id"))
	})
	router.Put("/workspaces/{id}/relay-routing", h.RelayRouting)
	router.Route("/workspaces/{id}/servers", func(r chi.Router) {
		r.Post("/test", h.TestWorkspaceServer)
		r.Post("/", h.SaveWorkspaceServer)
		r.Put("/{serverId}", h.SaveWorkspaceServer)
		r.Post("/{serverId}/test", h.TestWorkspaceServer)
		r.Get("/{serverId}", h.GetWorkspaceServer)
		r.Get("/{serverId}/sample", h.SampleWorkspaceServer)
		r.Delete("/{serverId}", h.DeleteWorkspaceServer)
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
	const credential = "regression secret"
	pin := "SHA256:" + strings.Repeat("A", 43)
	target := serverconn.Target{Name: "reports", Protocol: "ssh", Host: "node.example", Port: 22, Username: "reader", AuthType: "password", Root: "/proc"}
	// Answer the next invitation through a real broker socket and check the complete on-wire binding.
	answer := func(op, secret string, status int, result any) func() {
		done := make(chan struct{})
		go func() {
			defer close(done)
			var inv wire.Invoke
			control.SetReadDeadline(time.Now().Add(5 * time.Second))
			if err := control.ReadJSON(&inv); err != nil {
				t.Error(err)
				return
			}
			if inv.Kind != "server" || inv.Operation != op || inv.ResourceID != target.RelayResourceID() {
				t.Error("invalid resource invitation")
				return
			}
			c, _, err := websocket.DefaultDialer.Dial(baseURL+"/call/"+inv.ID, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer c.Close()
			c.SetReadDeadline(time.Now().Add(5 * time.Second))
			var meta wire.Request
			if c.ReadJSON(&meta) != nil || !meta.ValidServerCall() {
				t.Error("invalid request")
				return
			}
			var raw bytes.Buffer
			for int64(raw.Len()) < meta.ContentLength {
				k, b, e := c.ReadMessage()
				if e != nil || k != websocket.BinaryMessage {
					t.Error("invalid body")
					return
				}
				raw.Write(b)
			}
			var end wire.End
			var body serverconn.RelayCall
			if c.ReadJSON(&end) != nil || end.Type != "end" || json.Unmarshal(raw.Bytes(), &body) != nil || body.Secret != secret || body.Target != target || (op == "read" || op == "list") && body.Path != "/uptime" {
				t.Error("invalid fixed target or secret")
				return
			}
			if err := c.WriteJSON(wire.Response{Type: "response", Status: status, ContentType: "application/json"}); err != nil {
				t.Error(err)
				return
			}
			b, _ := json.Marshal(result)
			if c.WriteMessage(websocket.BinaryMessage, b) != nil || c.WriteJSON(wire.End{Type: "end"}) != nil {
				t.Error("failed to send result")
			}
		}()
		return func() { <-done }
	}
	root := "/workspaces/" + testWorkspaceID + "/servers"
	call := func(method, path string, in any, status int) []byte {
		t.Helper()
		r := newRequest(method, root+path, in)
		r.Header.Set("X-User-ID", testUserID)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status || bytes.Contains(w.Body.Bytes(), []byte(credential)) {
			t.Fatalf("%s %s: status %d, expected %d", method, path, w.Code, status)
		}
		return w.Body.Bytes()
	}
	cfg := map[string]any{"name": target.Name, "protocol": target.Protocol, "host": target.Host, "port": 22, "username": target.Username, "auth_type": target.AuthType, "secret": credential, "relay_id": station}
	done := answer("test", "", 403, map[string]string{"error": "ssh_host_untrusted"})
	out := call("POST", "/test", cfg, 403)
	done()
	if !bytes.Contains(out, []byte(errRelaySSHHostUntrusted.Error())) {
		t.Fatal("missing relay SSH trust error")
	}
	done = answer("test", "", 403, map[string]string{"error": "request denied"})
	call("POST", "/test", cfg, 502)
	done()
	done = answer("test", "", 409, map[string]string{"host_fingerprint": pin})
	out = call("POST", "/test", cfg, 409)
	done()
	if !bytes.Contains(out, []byte(pin)) {
		t.Fatal("missing confirmed station pin")
	}
	target.Fingerprint = pin
	cfg["host_fingerprint"] = pin
	done = answer("test", credential, 200, map[string]string{"status": "connected"})
	out = call("POST", "/", cfg, 201)
	done()
	var summary serverSummary
	if json.Unmarshal(out, &summary) != nil || summary.RelayID != id || summary.ConnectionMode != connectionModeRelay || summary.ID == "" {
		t.Fatal("binding missing in response")
	}
	path := "/" + summary.ID
	t.Cleanup(func() { testPool.Exec(context.Background(), "DELETE FROM workspace_server WHERE id=$1", summary.ID) })
	var ciphertext []byte
	if err := testPool.QueryRow(ctx, "SELECT credential FROM workspace_server WHERE workspace_id=$1 AND id=$2", wsID, summary.ID).Scan(&ciphertext); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*savedServer){func(s *savedServer) { s.RelayID.Valid = false }, func(s *savedServer) { s.RelayID = parseUUID(uuid.NewString()) }, func(s *savedServer) { s.Root = "/other" }} {
		copy := savedServer{serverSummary: summary}
		change(&copy)
		if _, err := box.OpenWithAAD(ciphertext, copy.aad()); err == nil {
			t.Fatal("credential accepted under a different route or root")
		}
	}
	bound := savedServer{serverSummary: summary}
	for _, op := range []string{"list", "read"} {
		var result any = serverconn.Listing{Entries: []serverconn.Entry{}}
		if op == "read" {
			result = serverconn.File{Content: []byte("fixture content")}
		}
		done = answer(op, credential, 200, result)
		value, err := h.runServer(ctx, bound, credential, serverconn.Operation{Operation: op, Path: "/uptime"})
		done()
		if err != nil || !reflect.DeepEqual(value, result) {
			t.Fatalf("%s returned %v: %v", op, value, err)
		}
	}
	// Saving a backup requires a fresh proof and the same verified host.
	// Use the connected station above as the backup of an offline primary.
	t.Run("trusted backup", func(t *testing.T) {
		offline := uuid.NewString()
		dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": offline, "workspace_id": testWorkspaceID, "name": "offline", "platform": "linux", "credential_hash": "test"})
		saved := savedServer{serverSummary: summary}
		saved.ID = uuid.NewString()
		saved.RelayID = parseUUID(offline)
		data, err := box.SealWithAAD([]byte(credential), saved.aad())
		if err != nil {
			t.Fatal(err)
		}
		if err := testPool.QueryRow(ctx, `INSERT INTO workspace_server (workspace_id,id,target,credential,relay_id) VALUES ($1,$2,$3,$4,$5) RETURNING updated_at`, testWorkspaceID, saved.ID, target, data, saved.RelayID).Scan(&saved.UpdatedAt); err != nil {
			t.Fatal(err)
		}
		dbfx.Cleanup(t, "DELETE FROM workspace_server WHERE workspace_id=$1 AND id=$2", testWorkspaceID, saved.ID)
		setRoute := func(primary string, ids []string, secret, promote string, want int) {
			t.Helper()
			req := newRequest("PUT", "/workspaces/"+testWorkspaceID+"/relay-routing", map[string]any{"kind": "server", "resource_id": saved.ID, "relay_id": primary, "promote_id": promote, "fallback_ids": ids, "revision": saved.UpdatedAt.UTC().Format(time.RFC3339Nano), "server_credential": secret})
			req.TLS = httptest.NewRequest("GET", "https://example.test/", nil).TLS
			req.Header.Set("X-User-ID", testUserID)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != want || bytes.Contains(rec.Body.Bytes(), []byte(credential)) {
				t.Fatalf("server route got %d want %d", rec.Code, want)
			}
		}
		update := func(ids []string, secret string, want int) {
			t.Helper()
			setRoute(offline, ids, secret, "", want)
		}
		refresh := func() {
			if err := testPool.QueryRow(ctx, `SELECT credential,updated_at,relay_fallback_ids FROM workspace_server WHERE workspace_id=$1 AND id=$2`, testWorkspaceID, saved.ID).Scan(&saved.cipher, &saved.UpdatedAt, &saved.fallbacks); err != nil {
				t.Fatal(err)
			}
			if got, ok := h.openServer(httptest.NewRecorder(), saved); !ok || got != credential {
				t.Fatal("invalid sealed server credential")
			}
		}
		update([]string{station}, "incorrect", 422)
		finish := answer("test", credential, 403, map[string]string{"error": "ssh_host_untrusted"})
		update([]string{station}, credential, 422)
		finish()
		finish = answer("test", credential, 200, map[string]string{"status": "connected"})
		update([]string{station}, credential, 200)
		finish()
		refresh()
		if len(saved.fallbacks) != 1 || saved.fallbacks[0] != id {
			t.Fatal("missing server backup")
		}
		before := bytes.Clone(saved.cipher)
		setRoute(offline, []string{station}, "", station, 200)
		refresh()
		if !bytes.Equal(saved.cipher, before) {
			t.Fatal("promotion changed a verified server credential")
		}
		setRoute(station, []string{offline}, "", offline, 400)
		forged := saved
		forged.fallbacks = nil
		if _, err := box.OpenWithAAD(saved.cipher, forged.aad()); err == nil {
			t.Fatal("backup missing from credential binding")
		}
		dbfx.Exec(t, "UPDATE workspace_relay SET session_id=$2,last_seen_at=now() WHERE id=$1", offline, uuid.NewString())
		dbfx.Exec(t, "INSERT INTO workspace_relay_pool (workspace_id, primary_relay_id, backup_relay_ids) VALUES ($1,$2,ARRAY[$3::uuid]) ON CONFLICT (workspace_id) DO UPDATE SET primary_relay_id=EXCLUDED.primary_relay_id, backup_relay_ids=EXCLUDED.backup_relay_ids", testWorkspaceID, station, offline)
		t.Cleanup(func() {
			testPool.Exec(context.Background(), "DELETE FROM workspace_relay_pool WHERE workspace_id=$1", testWorkspaceID)
		})
		finish = answer("read", credential, 200, serverconn.File{Content: []byte("fixture")})
		if _, err := h.runServer(ctx, saved, credential, serverconn.Operation{Operation: "read", Path: "/uptime"}); err != nil {
			t.Fatal(err)
		}
		finish()
		setRoute(station, []string{offline}, "", offline, 200)
		refresh()
		update([]string{}, "", 200)
		refresh()
		if len(saved.fallbacks) != 0 {
			t.Fatal("backup grant survived removal")
		}
	})
	foreign := savedServer{serverSummary: summary}
	foreign.Workspace = uuid.NewString()
	if _, err := h.runServer(ctx, foreign, credential, serverconn.Operation{Operation: "test"}); !errors.Is(err, relay.ErrOffline) {
		t.Fatal("relay available outside its workspace")
	}

	call("DELETE", path, nil, 204)
	oldPath := path
	call("POST", oldPath+"/test", map[string]string{}, 404)
	done = answer("test", credential, 200, map[string]string{"status": "connected"})
	out = call("POST", "/", cfg, 201)
	done()
	var replacement serverSummary
	if err := json.Unmarshal(out, &replacement); err != nil || replacement.ID == "" || replacement.ID == summary.ID || replacement.RelayID != id {
		t.Fatal("expected a new connection ID bound to the same station")
	}
	path = "/" + replacement.ID
	t.Cleanup(func() {
		testPool.Exec(context.Background(), "DELETE FROM workspace_server WHERE id=$1", replacement.ID)
	})
	call("GET", oldPath+"/sample", nil, 404)

	delete(cfg, "secret")
	delete(cfg, "relay_id")
	done = answer("test", credential, 200, map[string]string{"status": "connected"})
	call("POST", path+"/test", map[string]string{}, 200)
	done()
	target.Name = "renamed"
	cfg["name"] = target.Name
	done = answer("test", credential, 200, map[string]string{"status": "connected"})
	call("PUT", path, cfg, 200)
	done()
	done = answer("sample", credential, 200, serverconn.Sample{Status: "unavailable", Reason: "system_data_unavailable", SampledAt: time.Now()})
	out = call("GET", path+"/sample", nil, 200)
	done()
	if !bytes.Contains(out, []byte("system_data_unavailable")) {
		t.Fatal("authenticated sample reason lost")
	}
	if _, err := testPool.Exec(ctx, "UPDATE workspace_server SET next_sample_at='-infinity' WHERE id=$1", replacement.ID); err != nil {
		t.Fatal(err)
	}
	done = answer("sample", credential, 200, serverconn.Sample{Status: "partial", Reason: "fixture", SampledAt: time.Now()})
	if err := h.refreshDueServers(ctx); err != nil {
		t.Fatal(err)
	}
	done()
	out = call("GET", path+"/sample", nil, 200)
	if !bytes.Contains(out, []byte(`"status":"partial"`)) {
		t.Fatal("scheduled relay sample not stored")
	}
	cfg["relay_id"] = nil
	call("PUT", path, cfg, 400)
	cfg["relay_id"] = uuid.NewString()
	cfg["secret"] = credential
	call("PUT", path, cfg, 503)
	if _, err := testPool.Exec(ctx, "UPDATE workspace_relay SET last_seen_at=now()-interval '2 minutes' WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	cfg["relay_id"] = station
	call("POST", "/test", cfg, 503)
	if _, err := testPool.Exec(ctx, "UPDATE workspace_relay SET revoked_at=now(), session_id=NULL, credential_hash=NULL WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	cfg["relay_id"] = station
	call("POST", "/test", cfg, 503)
	// A revoked relay can be removed by an administrator after replacing credentials.
	cfg["relay_id"] = nil
	cfg["protocol"] = "ftp"
	delete(cfg, "host_fingerprint")
	call("PUT", path, cfg, 200)
	out = call("GET", path, nil, 200)
	if !bytes.Contains(out, []byte(`"relay_id":null`)) {
		t.Fatal("route did not switch to direct")
	}
	call("DELETE", path, nil, 204)
}
