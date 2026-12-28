package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestWorkspaceServerAuthorizationAndCredentials(t *testing.T) {
	h := testHandler
	ctx := context.Background()
	key := h.VCSSecretBox
	defer func() { h.VCSSecretBox = key }()
	h.VCSSecretBox = nil
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(h.Queries, "id"))
		r.Post("/servers", h.SaveWorkspaceServer)
		r.Get("/servers", h.ListWorkspaceServers)
		r.Put("/servers/{serverId}", h.SaveWorkspaceServer)
		r.Delete("/servers/{serverId}", h.DeleteWorkspaceServer)
		r.Get("/servers/{serverId}", h.GetWorkspaceServer)
		r.Get("/servers/{serverId}/sample", h.SampleWorkspaceServer)
		r.Post("/servers/{serverId}/operations", h.UseWorkspaceServer)
	})
	base := "/api/workspaces/" + testWorkspaceID + "/servers"
	cred := "fixture-password-only"
	cfg := map[string]any{"name": "fixture", "protocol": "ftp", "host": "127.0.0.1", "port": 21, "username": "user", "auth_type": "password", "secret": cred}
	userID := testUserID
	token := ""
	call := func(method, url string, body any, want int) string {
		t.Helper()
		req := newRequest(method, url, body)
		req.Header.Set("X-User-ID", userID)
		req.Header.Del("X-Workspace-ID")
		var route http.Handler = router
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
			route = middleware.Auth(h.Queries, nil, nil)(route)
		}
		w := httptest.NewRecorder()
		route.ServeHTTP(w, req)
		out := w.Body.String()
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, url, w.Code, want, out)
		}
		if strings.Contains(out, cred) {
			t.Fatal("credential disclosed")
		}
		return out
	}
	call("POST", base, cfg, 503)
	box, e := secretbox.New(bytes.Repeat([]byte{42}, 32))
	if e != nil {
		t.Fatal(e)
	}
	h.VCSSecretBox = box
	out := call("POST", base, cfg, 201)
	var s serverSummary
	if e := json.Unmarshal([]byte(out), &s); e != nil || !s.HasSecret || s.ID == "" || s.ConnectionMode != connectionModeDirect {
		t.Fatal(out, e)
	}
	url := base + "/" + s.ID
	t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM workspace_server WHERE id=$1`, s.ID) })
	var ciphertext []byte
	dbfx.QueryRow(t, `SELECT credential FROM workspace_server WHERE workspace_id=$1 AND id=$2`, testWorkspaceID, s.ID).Scan(&ciphertext)
	if bytes.Contains(ciphertext, []byte(cred)) {
		t.Fatal("stored plaintext")
	}
	if _, e := box.OpenWithAAD(ciphertext, []byte("other workspace")); e == nil {
		t.Fatal("missing owner binding")
	}
	delete(cfg, "secret")
	cfg["name"] = "renamed"
	call("PUT", url, cfg, 200)
	cfg["host"] = "new-host"
	call("PUT", url, cfg, 400)
	cfg["host"] = "127.0.0.1"
	cfg["secret"] = "rotated-fixture"
	call("PUT", url, cfg, 200)
	member := dbfx.User(t, "Server viewer", uuid.NewString()+"@test.invalid")
	dbfx.Member(t, testWorkspaceID, member, "member")
	userID = member
	call("GET", base+"?limit=0", nil, 400)
	if data := call("GET", base+"?limit=1&offset=1000", nil, 200); strings.TrimSpace(data) != "[]" {
		t.Fatal(data)
	}
	call("GET", base, nil, 200)
	call("GET", url, nil, 200)
	call("PUT", url, cfg, 403)
	call("DELETE", url, nil, 403)
	call("POST", url+"/operations", map[string]string{"operation": "list"}, 403)
	userID = testUserID
	other := dbfx.Workspace(t, "Other workspace", uuid.NewString())
	dbfx.Member(t, other, testUserID, "owner")
	call("GET", "/api/workspaces/"+other+"/servers/"+s.ID, nil, 404)
	// A fresh active token resolves through the real bearer middleware without per-agent provisioning.
	aid := createHandlerTestAgent(t, "Server task", nil)
	task := createHandlerTestTaskForAgent(t, aid)
	token = "mat_" + uuid.NewString()
	dbfx.Exec(t, `INSERT INTO task_token(token_hash,task_id,agent_id,workspace_id,user_id,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')`, auth.HashToken(token), task, aid, testWorkspaceID, testUserID)
	t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM task_token WHERE task_id=$1`, task) })
	call("GET", base, nil, 200)
	call("POST", url+"/operations", map[string]string{"operation": "exec"}, 400)
	call("POST", url+"/operations", map[string]string{"operation": "sample", "host": "override"}, 400)
	call("DELETE", url, nil, 403)
	call("GET", "/api/workspaces/"+other+"/servers", nil, 403)
	data := call("POST", url+"/operations", map[string]string{"operation": "sample"}, 200)
	var sample serverconn.Sample
	if e := json.Unmarshal([]byte(data), &sample); e != nil || sample.Status != "unavailable" {
		t.Fatal(data, e)
	}
	sample.Status = "available"
	sample.SampledAt = time.Now().Add(-time.Hour)
	sample.LastSuccess = &sample.SampledAt
	dbfx.Exec(t, `UPDATE workspace_server SET sample=$1 WHERE id=$2`, sample, s.ID)
	data = call("GET", url+"/sample", nil, 200)
	if !strings.Contains(data, `"status":"stale"`) {
		t.Fatal(data)
	}
	bearer := token
	token = ""
	call("DELETE", url, nil, 204)
	token = bearer
	call("POST", url+"/operations", map[string]string{"operation": "read", "path": "/report"}, 404)
	dbfx.Exec(t, `UPDATE task_token SET expires_at=now()-interval '1 second' WHERE task_id=$1`, task)
	call("GET", base, nil, 401)
	dbfx.Exec(t, `UPDATE task_token SET expires_at=now()+interval '10 minutes' WHERE task_id=$1`, task)
	dbfx.Exec(t, `UPDATE agent_task_queue SET status='completed' WHERE id=$1`, task)
	call("GET", base, nil, 401)
}

func TestWorkspaceServerSampler(t *testing.T) {
	ctx := context.Background()
	tx, e := testPool.Begin(ctx)
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback(ctx)
	// Shadow the resource table on a dedicated database session. This keeps
	// other test workspaces out of the cross-tenant worker's eligibility query.
	if _, e = tx.Exec(ctx, `CREATE TEMPORARY TABLE workspace_server (LIKE public.workspace_server INCLUDING ALL) ON COMMIT DROP`); e != nil {
		t.Fatal(e)
	}
	ws, id := uuid.NewString(), uuid.NewString()
	target := serverconn.Target{Name: "sampler", Protocol: "ftp", Host: "127.0.0.1", Port: 21, Username: "viewer", AuthType: "password"}
	s := savedServer{serverSummary: serverSummary{Workspace: ws, ID: id, Target: target}}
	box, e := secretbox.New(bytes.Repeat([]byte{7}, 32))
	if e != nil {
		t.Fatal(e)
	}
	cipher, e := box.SealWithAAD([]byte("worker-test"), s.aad())
	if e != nil {
		t.Fatal(e)
	}
	if _, e = tx.Exec(ctx, `INSERT INTO workspace_server(workspace_id,id,target,credential) VALUES($1,$2,$3,$4)`, ws, id, target, cipher); e != nil {
		t.Fatal(e)
	}
	h := &Handler{DB: tx, VCSSecretBox: box}
	if e := h.refreshDueServers(ctx); e != nil {
		t.Fatal(e)
	}
	var sample serverconn.Sample
	var next time.Time
	if e := tx.QueryRow(ctx, `SELECT sample,next_sample_at FROM workspace_server WHERE workspace_id=$1 AND id=$2`, ws, id).Scan(&sample, &next); e != nil {
		t.Fatal(e)
	}
	if sample.Status != "unavailable" || !next.After(sample.SampledAt) {
		t.Fatal(sample, next)
	}
	if _, e := tx.Exec(ctx, `DELETE FROM workspace_server WHERE workspace_id=$1 AND id=$2`, ws, id); e != nil {
		t.Fatal(e)
	}
	if e := h.refreshDueServers(ctx); e != nil {
		t.Fatal(e)
	}
	var n int
	if e := tx.QueryRow(ctx, `SELECT count(*) FROM workspace_server WHERE workspace_id=$1 AND id=$2`, ws, id).Scan(&n); e != nil || n != 0 {
		t.Fatal(n, e)
	}
}
