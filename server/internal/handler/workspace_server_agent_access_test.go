package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

func TestServerAgentAllowed(t *testing.T) {
	agent := uuid.NewString()
	for _, c := range []struct {
		name    string
		access  string
		allowed []string
		agent   string
		want    bool
	}{
		{"all admits any agent", serverAgentAccessAll, nil, agent, true},
		{"selected admits a listed agent", serverAgentAccessSelected, []string{uuid.NewString(), agent}, agent, true},
		{"selected compares canonical ids", serverAgentAccessSelected, []string{agent}, "  " + agent, false},
		{"selected accepts other spellings of the id", serverAgentAccessSelected, []string{agent}, "{" + agent + "}", true},
		{"selected denies an unlisted agent", serverAgentAccessSelected, []string{uuid.NewString()}, agent, false},
		{"empty selection denies", serverAgentAccessSelected, []string{}, agent, false},
		{"missing agent id denies", serverAgentAccessSelected, []string{agent}, "", false},
		{"unknown mode denies", "", []string{agent}, agent, false},
	} {
		if got := serverAgentAllowed(c.access, c.allowed, c.agent); got != c.want {
			t.Errorf("%s: got %v want %v", c.name, got, c.want)
		}
	}
}

func TestApplyServerAgentAccess(t *testing.T) {
	text := func(s string) *string { return &s }
	list := func(ids ...string) *[]string { return &ids }
	a, b := uuid.NewString(), uuid.NewString()

	var created savedServer
	if !applyServerAgentAccess(httptest.NewRecorder(), &created, serverInput{}, false) ||
		created.AgentAccess != serverAgentAccessSelected || created.AllowedAgentIDs == nil || len(created.AllowedAgentIDs) != 0 {
		t.Fatalf("a new server must default to no agents: %+v", created.serverSummary)
	}

	stored := savedServer{serverSummary: serverSummary{AgentAccess: serverAgentAccessAll, AllowedAgentIDs: []string{a}}}
	if !applyServerAgentAccess(httptest.NewRecorder(), &stored, serverInput{}, true) ||
		stored.AgentAccess != serverAgentAccessAll || len(stored.AllowedAgentIDs) != 1 {
		t.Fatalf("an edit without access fields must keep the stored access: %+v", stored.serverSummary)
	}

	if !applyServerAgentAccess(httptest.NewRecorder(), &stored, serverInput{AgentAccess: text("selected"), AllowedAgentIDs: list(b, b, a)}, true) ||
		stored.AgentAccess != serverAgentAccessSelected || len(stored.AllowedAgentIDs) != 2 {
		t.Fatalf("selection not applied: %+v", stored.serverSummary)
	}

	for _, in := range []serverInput{{AgentAccess: text("everyone")}, {AllowedAgentIDs: list("not-a-uuid")}} {
		w := httptest.NewRecorder()
		var s savedServer
		if applyServerAgentAccess(w, &s, in, false) || w.Code != http.StatusBadRequest {
			t.Fatalf("invalid access input accepted: %d", w.Code)
		}
	}
}

func TestWorkspaceServerAgentAccessEnforced(t *testing.T) {
	h := testHandler
	ctx := context.Background()
	key := h.VCSSecretBox
	defer func() { h.VCSSecretBox = key }()
	box, e := secretbox.New(bytes.Repeat([]byte{43}, 32))
	if e != nil {
		t.Fatal(e)
	}
	h.VCSSecretBox = box
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(h.Queries, "id"))
		r.Post("/servers", h.SaveWorkspaceServer)
		r.Put("/servers/{serverId}", h.SaveWorkspaceServer)
		r.Post("/servers/{serverId}/operations", h.UseWorkspaceServer)
	})
	base := "/api/workspaces/" + testWorkspaceID + "/servers"
	token := ""
	call := func(method, url string, body any) (int, string) {
		t.Helper()
		req := newRequest(method, url, body)
		req.Header.Set("X-User-ID", testUserID)
		req.Header.Del("X-Workspace-ID")
		var route http.Handler = router
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
			route = middleware.Auth(h.Queries, nil, nil)(route)
		}
		w := httptest.NewRecorder()
		route.ServeHTTP(w, req)
		return w.Code, w.Body.String()
	}
	cfg := map[string]any{"name": "access fixture", "protocol": "ftp", "host": "127.0.0.1", "port": 21, "username": "user", "auth_type": "password", "secret": "fixture-password-only"}
	code, out := call("POST", base, cfg)
	if code != http.StatusCreated {
		t.Fatal(code, out)
	}
	var s serverSummary
	if e := json.Unmarshal([]byte(out), &s); e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM workspace_server WHERE id=$1`, s.ID) })
	if s.AgentAccess != serverAgentAccessSelected || len(s.AllowedAgentIDs) != 0 {
		t.Fatalf("new server must allow no agent by default: %s", out)
	}
	url := base + "/" + s.ID

	listed := createHandlerTestAgent(t, "Server listed agent", nil)
	other := createHandlerTestAgent(t, "Server other agent", nil)
	foreign := uuid.NewString()
	delete(cfg, "secret")
	cfg["agent_access"] = "selected"
	cfg["allowed_agent_ids"] = []string{listed, foreign}
	if code, out = call("PUT", url, cfg); code != http.StatusOK {
		t.Fatal(code, out)
	}
	if e := json.Unmarshal([]byte(out), &s); e != nil || len(s.AllowedAgentIDs) != 1 || s.AllowedAgentIDs[0] != listed {
		t.Fatalf("only workspace agents may be stored: %s", out)
	}

	useAs := func(agent string) {
		task := createHandlerTestTaskForAgent(t, agent)
		token = "mat_" + uuid.NewString()
		dbfx.Exec(t, `INSERT INTO task_token(token_hash,task_id,agent_id,workspace_id,user_id,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')`, auth.HashToken(token), task, agent, testWorkspaceID, testUserID)
		t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM task_token WHERE task_id=$1`, task) })
	}
	list := map[string]string{"operation": "list", "path": "/"}
	exec := map[string]any{"operation": "exec", "command": "id"}
	read := map[string]string{"operation": "read", "path": "/report"}

	useAs(other)
	for _, op := range []any{list, exec, read} {
		if code, out = call("POST", url+"/operations", op); code != http.StatusForbidden {
			t.Fatalf("an unlisted agent reached the host: %d %s", code, out)
		}
	}
	// A sample stays available to any active task.
	if code, out = call("POST", url+"/operations", map[string]string{"operation": "sample"}); code != http.StatusOK {
		t.Fatalf("sample must stay open: %d %s", code, out)
	}

	// The listed agent passes authorization. Connection policy then refuses the
	// fixture's loopback host, so the call ends there with a 400 instead.
	useAs(listed)
	if code, out = call("POST", url+"/operations", list); code != http.StatusBadRequest {
		t.Fatalf("a listed agent must pass authorization: %d %s", code, out)
	}

	token = ""
	cfg["agent_access"] = "all"
	if code, out = call("PUT", url, cfg); code != http.StatusOK {
		t.Fatal(code, out)
	}
	useAs(other)
	if code, out = call("POST", url+"/operations", list); code != http.StatusBadRequest {
		t.Fatalf("access for all agents must admit any agent: %d %s", code, out)
	}
}
