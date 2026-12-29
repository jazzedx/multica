package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestWorkspaceRelayLifecycle(t *testing.T) {
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	ws := f.Workspace(t, "Relay lifecycle", "relay-"+uuid.NewString())
	f.Member(t, ws, testUserID, "owner")
	other := f.Workspace(t, "Second workspace", "relay-"+uuid.NewString())
	f.Member(t, other, testUserID, "admin")
	user := f.User(t, "Member", "member-"+uuid.NewString()+"@example.test")
	f.Member(t, ws, user, "member")
	memberToken, err := generateTestJWT(user, "member@example.test", "Member")
	if err != nil {
		t.Fatal(err)
	}
	newServer := func() *httptest.Server {
		router, _ := NewRouterWithOptions(testPool, realtime.NewHub(), events.New(), analytics.NoopClient{}, nil, RouterOptions{})
		s := httptest.NewTLSServer(router)
		t.Cleanup(s.Close)
		return s
	}
	s := newServer()
	path := "/api/workspaces/" + ws + "/relays"
	otherPath := "/api/workspaces/" + other + "/relays"
	call := func(s *httptest.Server, method, path, bearer, body string, want int) map[string]any {
		t.Helper()
		req, err := http.NewRequest(method, s.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, err := s.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != want {
			t.Fatalf("%s %s: got %d want %d", method, path, resp.StatusCode, want)
		}
		var out map[string]any
		if want != 204 {
			if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
				t.Fatal(err)
			}
		}
		return out
	}
	call(s, "GET", otherPath, memberToken, "", 404)
	call(s, "POST", path, memberToken, `{"name":"x"}`, 403)
	created := call(s, "POST", path, testToken, `{"name":"Relay one"}`, 201)
	id := created["id"].(string)
	call(s, "GET", path, memberToken, "", 403)
	call(s, "GET", path+"/"+id, memberToken, "", 403)
	choicesPath := "/api/workspaces/" + ws + "/relay-choices"
	choices := call(s, "GET", choicesPath, memberToken, "", 200)["relays"].([]any)
	if len(choices) != 1 {
		t.Fatalf("got %d relay choices", len(choices))
	}
	if choice := choices[0].(map[string]any); choice["id"] != id || choice["name"] != "Relay one" || len(choice) != 4 {
		t.Fatalf("unexpected relay choice: %v", choice)
	}
	call(s, "GET", "/api/workspaces/"+other+"/relay-choices", memberToken, "", 404)
	call(s, "GET", choicesPath, "", "", 401)
	routing := "/api/workspaces/" + ws + "/relay-routing"
	call(s, "GET", routing, memberToken, "", 403)
	call(s, "PUT", routing, memberToken, "{}", 403)
	call(s, "GET", routing, testToken, "", 200)
	code := created["enrollment_token"].(string)
	if _, err := time.Parse(time.RFC3339Nano, created["expires_at"].(string)); err != nil {
		t.Fatal(err)
	}
	f.Cleanup(t, "DELETE FROM workspace_relay WHERE workspace_id=$1", ws)
	checkHash := func(column, token string) {
		t.Helper()
		var value string
		f.QueryRow(t, "SELECT "+column+" FROM workspace_relay WHERE id=$1", id).Scan(&value)
		digest := sha256.Sum256([]byte(token))
		if value != hex.EncodeToString(digest[:]) {
			t.Fatalf("unexpected %s", column)
		}
	}
	checkHash("enrollment_hash", code)
	// Reopening the registration commands reissues a one-time code for a pending station.
	enrollmentPath := path + "/" + id + "/enrollment"
	call(s, "POST", enrollmentPath, memberToken, "", 403)
	call(s, "POST", otherPath+"/"+id+"/enrollment", testToken, "", 404)
	reissued := call(s, "POST", enrollmentPath, testToken, "", 200)
	if reissued["id"] != id || reissued["enrollment_token"] == code {
		t.Fatalf("unexpected reissued code: %v", reissued)
	}
	if _, err := time.Parse(time.RFC3339Nano, reissued["expires_at"].(string)); err != nil {
		t.Fatal(err)
	}
	code = reissued["enrollment_token"].(string)
	checkHash("enrollment_hash", code)
	checkStatus := func(want string) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for {
			out := call(s, "GET", path, testToken, "", 200)
			if out["can_manage"] != true {
				t.Fatal("owner cannot manage")
			}
			rows := out["relays"].([]any)
			if len(rows) != 1 {
				t.Fatalf("got %d rows", len(rows))
			}
			row := rows[0].(map[string]any)
			if row["id"] != id {
				t.Fatal("unexpected relay ID")
			}
			if row["status"] == want {
				fields := 6
				if want == "online" || want == "offline" {
					fields++
					if row["upgrade"] == nil {
						t.Fatal("missing upgrade metadata")
					}
				}
				if len(row) != fields {
					t.Fatalf("unexpected public relay fields: %v", row)
				}
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("got %v want %s", row["status"], want)
			}
			time.Sleep(15 * time.Millisecond)
		}
	}
	record := path + "/" + id + "/record"
	pause := path + "/" + id + "/pause"
	checkStatus("pending")
	call(s, "PUT", pause, testToken, `{"paused":true}`, 404)
	if got := call(s, "DELETE", record, testToken, "", 409)["code"]; got != "relay_not_revoked" {
		t.Fatalf("pending relay delete code = %v", got)
	}
	call(s, "DELETE", record, memberToken, "", 403)
	call(s, "DELETE", record, "", "", 401)
	call(s, "DELETE", otherPath+"/"+id+"/record", testToken, "", 404)
	call(s, "DELETE", path+"/invalid/record", testToken, "", 400)
	call(s, "DELETE", path+"/"+id, memberToken, "", 403)
	call(s, "DELETE", otherPath+"/"+id, testToken, "", 404)
	if len(call(s, "GET", otherPath, testToken, "", 200)["relays"].([]any)) != 0 {
		t.Fatal("foreign relay listed")
	}
	// A workspace admin can create a station; the database clock enforces its enrollment deadline.
	adminStation := call(s, "POST", otherPath, testToken, `{"name":"Expired"}`, 201)
	f.Cleanup(t, "DELETE FROM workspace_relay WHERE workspace_id=$1", other)
	if _, err := testPool.Exec(t.Context(), "UPDATE workspace_relay SET enrollment_expires_at=now()-interval '1 second' WHERE id=$1", adminStation["id"]); err != nil {
		t.Fatal(err)
	}
	call(s, "POST", "/api/relay/enroll", "", fmt.Sprintf(`{"platform":"windows","enrollment_token":%q}`, adminStation["enrollment_token"]), 401)
	adminPath := otherPath + "/" + adminStation["id"].(string)
	call(s, "DELETE", adminPath, testToken, "", 204)
	call(s, "DELETE", adminPath+"/record", testToken, "", 204)
	enroll := func(platform string) string {
		return fmt.Sprintf(`{"platform":%q,"enrollment_token":%q}`, platform, code)
	}
	call(s, "POST", "/api/relay/enroll", "", enroll("darwin"), 400)
	// Real HTTP on the public listener, including an untrusted TLS-forwarding header.
	plain, err := http.NewRequest("POST", testServer.URL+"/api/relay/enroll", strings.NewReader(enroll("linux")))
	if err != nil {
		t.Fatal(err)
	}
	plain.Header.Set("X-Forwarded-Proto", "https")
	reply, err := testServer.Client().Do(plain)
	if err != nil {
		t.Fatal(err)
	}
	reply.Body.Close()
	if reply.StatusCode != 400 {
		t.Fatalf("plaintext enrollment returned %d", reply.StatusCode)
	}
	type enrollment struct {
		status   int
		identity map[string]any
		err      error
	}
	attempts := make(chan enrollment, 2)
	gate := make(chan struct{})
	for range 2 {
		go func() {
			<-gate
			r, err := s.Client().Post(s.URL+"/api/relay/enroll", "application/json", strings.NewReader(enroll("linux")))
			if err != nil {
				attempts <- enrollment{err: err}
				return
			}
			defer r.Body.Close()
			var result map[string]any
			err = json.NewDecoder(r.Body).Decode(&result)
			attempts <- enrollment{r.StatusCode, result, err}
		}()
	}
	close(gate)
	var identity map[string]any
	statuses := map[int]int{}
	for range 2 {
		a := <-attempts
		if a.err != nil {
			t.Fatal(a.err)
		}
		statuses[a.status]++
		if a.status == 200 {
			identity = a.identity
		}
	}
	if statuses[200] != 1 || statuses[401] != 1 {
		t.Fatalf("competing enrollment responses: %v", statuses)
	}
	token := identity["token"].(string)
	if identity["relay_id"] != id {
		t.Fatal("wrong relay identity")
	}
	checkHash("credential_hash", token)
	call(s, "POST", enrollmentPath, testToken, "", 409)
	call(s, "POST", "/api/relay/enroll", "", enroll("windows"), 401)
	checkStatus("offline")
	call(s, "PUT", pause, "", `{"paused":true}`, 401)
	call(s, "PUT", pause, memberToken, `{"paused":true}`, 403)
	call(s, "PUT", otherPath+"/"+id+"/pause", testToken, `{"paused":true}`, 404)
	call(s, "PUT", path+"/invalid/pause", testToken, `{"paused":true}`, 400)
	call(testServer, "PUT", pause, testToken, `{"paused":true}`, 400)
	if call(s, "GET", path+"/"+id, testToken, "", 200)["paused"] != false {
		t.Fatal("relay was paused without authorization")
	}
	for range 2 {
		if call(s, "PUT", pause, testToken, `{"paused":true}`, 200)["ok"] != true {
			t.Fatal("pause not acknowledged")
		}
	}
	for _, body := range []string{`{}`, `{"paused":null}`, `{"paused":"false"}`, `{"paused":false,"extra":true}`, `{"paused":false}{}`} {
		call(s, "PUT", pause, testToken, body, 400)
	}
	// A second API process must be able to authenticate against the persisted identity.
	second := newServer()
	stubCLIBinaries(t, "linux-amd64")
	report := "linux/amd64 0.14.0 " + sha256Hex([]byte("cli-for-linux-amd64"))
	dial := func(s *httptest.Server, key string, want int) *websocket.Conn {
		t.Helper()
		d := websocket.Dialer{TLSClientConfig: s.Client().Transport.(*http.Transport).TLSClientConfig}
		c, resp, err := d.Dial("wss"+strings.TrimPrefix(s.URL, "https")+"/api/relay/connect", http.Header{"Authorization": []string{"Bearer " + key}, "X-Multica-Relay-Runtime": []string{report}})
		if resp == nil || resp.StatusCode != want {
			t.Fatalf("handshake status want %d: %v", want, err)
		}
		resp.Body.Close()
		if c != nil {
			t.Cleanup(func() { c.Close() })
		}
		return c
	}
	dial(second, code, 401)
	first := dial(second, token, 101)
	checkStatus("online")
	if call(second, "GET", path+"/"+id, testToken, "", 200)["paused"] != true {
		t.Fatal("pause was lost on reconnect")
	}
	call(second, "PUT", pause, testToken, `{"paused":false}`, 200)
	if call(s, "GET", path, testToken, "", 200)["relays"].([]any)[0].(map[string]any)["paused"] != false {
		t.Fatal("resume not reflected in list")
	}
	checkUpgrade := func(want string) {
		t.Helper()
		row := call(s, "GET", path+"/"+id, testToken, "", 200)
		upgrade := row["upgrade"].(map[string]any)
		if upgrade["status"] != want {
			t.Fatalf("detail upgrade = %v", upgrade)
		}
		if want == "current" && (upgrade["running_version"] != "0.14.0" || upgrade["goarch"] != "amd64" || upgrade["goos"] != "linux") {
			t.Fatalf("detail runtime = %v", upgrade)
		}
		if want == "unknown" && len(upgrade) != 1 {
			t.Fatalf("stale runtime = %v", upgrade)
		}
		list := call(s, "GET", path, testToken, "", 200)["relays"].([]any)
		if list[0].(map[string]any)["upgrade"].(map[string]any)["status"] != want {
			t.Fatalf("list disagrees with detail")
		}
	}
	call(s, "GET", otherPath+"/"+id, testToken, "", 404)
	checkUpgrade("current")
	first.Close()
	checkStatus("offline")
	checkUpgrade("unknown")
	report = "" // A legacy station replaces the reporting session.
	call(s, "DELETE", record, testToken, "", 409)
	live := dial(second, token, 101)
	checkStatus("online")
	checkUpgrade("unknown")
	call(s, "DELETE", record, testToken, "", 409)
	git := f.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "relay_id": id, "provider": "gitlab", "instance_url": "https://git.example.test", "account_login": "", "access_token_encrypted": "", "webhook_secret_encrypted": ""})
	mcp := f.Insert(t, "workspace_mcp_server", testutil.Cols{"workspace_id": ws, "relay_id": id, "name": "Tools", "config": `{}`})
	server := f.Insert(t, "workspace_server", testutil.Cols{"id": uuid.NewString(), "workspace_id": ws, "relay_id": id, "target": `{}`, "credential": []byte("fixture")})
	call(s, "DELETE", path+"/"+id, testToken, "", 204)
	checkStatus("revoked")
	call(s, "PUT", pause, testToken, `{"paused":false}`, 404)
	live.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, _, err = live.ReadMessage()
	if !websocket.IsCloseError(err, 1008) {
		t.Fatalf("revocation: %v", err)
	}
	dial(second, token, 401)
	call(s, "POST", "/api/relay/enroll", "", enroll("linux"), 401)
	var erased bool
	if err := testPool.QueryRow(context.Background(), "SELECT credential_hash IS NULL AND enrollment_hash IS NULL AND session_id IS NULL FROM workspace_relay WHERE id=$1", id).Scan(&erased); err != nil || !erased {
		t.Fatalf("credential material retained: %v", err)
	}

	for _, step := range []struct {
		table, resource   string
		git, mcp, servers float64
	}{
		{"vcs_connection", git, 1, 1, 1},
		{"workspace_mcp_server", mcp, 0, 1, 1},
		{"workspace_server", server, 0, 0, 1},
	} {
		conflict := call(s, "DELETE", record, testToken, "", 409)
		refs, ok := conflict["references"].(map[string]any)
		if !ok || conflict["code"] != "relay_in_use" || refs["git"] != step.git || refs["mcp"] != step.mcp || refs["servers"] != step.servers {
			t.Fatalf("unexpected conflict: %v", conflict)
		}
		// The previous refusal must preserve this exact binding until a user changes it.
		if n, err := testPool.Exec(t.Context(), "UPDATE "+step.table+" SET relay_id=NULL WHERE workspace_id=$1 AND id=$2 AND relay_id=$3", ws, step.resource, id); err != nil || n.RowsAffected() != 1 {
			t.Fatalf("unbind %s: rows=%d err=%v", step.table, n.RowsAffected(), err)
		}
	}
	call(s, "DELETE", record, testToken, "", 204)
	call(s, "DELETE", record, testToken, "", 404)
	if n := len(call(s, "GET", path, testToken, "", 200)["relays"].([]any)); n != 0 {
		t.Fatalf("listed %d relays after deletion", n)
	}
}

func TestWorkspaceRelayRecordConcurrentDelete(t *testing.T) {
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	id := f.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "Concurrent delete"})
	path := "/api/workspaces/" + testWorkspaceID + "/relays/" + id + "/record"
	machine := authRequestWithAgent(t, "DELETE", path, nil, getAgentID(t))
	machine.Body.Close()
	if machine.StatusCode != 403 {
		t.Fatalf("agent delete = %d, want 403", machine.StatusCode)
	}
	pause := authRequestWithAgent(t, "PUT", "/api/workspaces/"+testWorkspaceID+"/relays/"+id+"/pause", map[string]bool{"paused": true}, getAgentID(t))
	pause.Body.Close()
	if pause.StatusCode != 403 {
		t.Fatalf("agent pause = %d, want 403", pause.StatusCode)
	}

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	tx, err := testPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	q := db.New(tx)
	relayID, err := util.ParseUUID(id)
	if err != nil {
		t.Fatal(err)
	}
	ws, err := util.ParseUUID(testWorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = q.LockWorkspaceRelayForBinding(ctx, db.LockWorkspaceRelayForBindingParams{ID: relayID, WorkspaceID: ws})
	if err != nil {
		t.Fatal(err)
	}
	name := "concurrent-" + uuid.NewString()
	f.Cleanup(t, "DELETE FROM workspace_mcp_server WHERE workspace_id=$1 AND name=$2", testWorkspaceID, name)
	if _, err := tx.Exec(ctx, `INSERT INTO workspace_mcp_server(workspace_id, relay_id, name, config) VALUES ($1,$2,$3,'{}')`, ws, relayID, name); err != nil {
		t.Fatal(err)
	}
	// Make revocation and an older binding visible while deletion waits on the station.
	if _, err := q.RevokeWorkspaceRelay(ctx, db.RevokeWorkspaceRelayParams{ID: relayID, WorkspaceID: ws}); err != nil {
		t.Fatal(err)
	}
	type result struct {
		status int
		err    error
	}
	replies := make(chan result, 2)
	deleteRecord := func() {
		req, err := http.NewRequestWithContext(ctx, "DELETE", testServer.URL+path, nil)
		if err != nil {
			replies <- result{err: err}
			return
		}
		req.Header.Set("Authorization", "Bearer "+testToken)
		resp, err := testServer.Client().Do(req)
		if err != nil {
			replies <- result{err: err}
			return
		}
		resp.Body.Close()
		replies <- result{status: resp.StatusCode}
	}
	go deleteRecord()
	for {
		var blocked bool
		err := testPool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)))`, int32(tx.Conn().PgConn().PID())).Scan(&blocked)
		if err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		select {
		case r := <-replies:
			t.Fatalf("delete completed before binding committed: %+v", r)
		case <-time.After(5 * time.Millisecond):
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if r := <-replies; r.err != nil || r.status != 409 {
		t.Fatalf("delete after binding committed: %+v", r)
	}
	if got := f.Count(t, `SELECT count(*) FROM workspace_mcp_server WHERE workspace_id=$1 AND relay_id=$2`, ws, relayID); got != 1 {
		t.Fatalf("retained bindings = %d", got)
	}
	f.Exec(t, "DELETE FROM workspace_mcp_server WHERE workspace_id=$1 AND name=$2", ws, name)
	go deleteRecord()
	go deleteRecord()
	statuses := map[int]int{}
	for range 2 {
		r := <-replies
		if r.err != nil {
			t.Fatal(r.err)
		}
		statuses[r.status]++
	}
	if statuses[204] != 1 || statuses[404] != 1 {
		t.Fatalf("competing delete results: %v", statuses)
	}
}
