package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWorkspaceRelayResourceSettings(t *testing.T) {
	t.Setenv("MULTICA_VCS_INTEGRATION_ENABLED", "true")
	t.Setenv("MULTICA_VCS_SECRET_KEY", base64.StdEncoding.EncodeToString([]byte(strings.Repeat("r", 32))))
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	ws := f.Workspace(t, "Relay settings", "rs-"+uuid.NewString())
	f.Member(t, ws, testUserID, "owner")
	other := f.Workspace(t, "Other settings", "rs-"+uuid.NewString())
	f.Member(t, other, testUserID, "admin")
	station := f.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": ws, "name": "Unprovisioned station"})
	foreign := f.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": other, "name": "Foreign station"})
	router, h := NewRouterWithOptions(testPool, realtime.NewHub(), events.New(), analytics.NoopClient{}, nil, RouterOptions{})
	s := httptest.NewTLSServer(router)
	defer s.Close()

	bearer := testToken
	call := func(method, path string, body any, status int, dst any) {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r, err := http.NewRequestWithContext(t.Context(), method, s.URL+"/api/workspaces/"+ws+path, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Content-Type", "application/json")
		if bearer != "" {
			r.Header.Set("Authorization", "Bearer "+bearer)
		}
		res, err := s.Client().Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != status {
			msg, _ := io.ReadAll(res.Body)
			t.Fatalf("%s %s = %d, want %d: %s", method, path, res.StatusCode, status, msg)
		}
		if dst != nil {
			if err := json.NewDecoder(res.Body).Decode(dst); err != nil {
				t.Fatal(err)
			}
		}
	}
	cfg := map[string]any{"type": "relay-adapter", "adapter": "ones"}
	var mcp map[string]any
	call("POST", "/mcp-servers", map[string]any{"name": "ones", "config": cfg}, 400, nil)
	call("POST", "/mcp-servers", map[string]any{"name": "ones", "relay_id": foreign, "config": cfg}, 400, nil)
	call("POST", "/mcp-servers", map[string]any{"name": "ones", "relay_id": station, "config": cfg}, 201, &mcp)
	mid := mcp["id"].(string)
	f.Cleanup(t, "DELETE FROM workspace_mcp_server WHERE id=$1", mid)
	mcpPath := "/mcp-servers/" + mid
	call("PUT", mcpPath, map[string]any{"personal_auth": true}, 200, &mcp)
	if mcp["personal_auth"] != true || mcp["relay_id"] != station || mcp["config"] != nil {
		t.Fatal("invalid MCP metadata")
	}
	call("PUT", mcpPath, map[string]any{"personal_auth": false, "relay_id": nil}, 400, nil)
	u := func(s string) pgtype.UUID {
		var id pgtype.UUID
		if err := id.Scan(s); err != nil {
			t.Fatal(err)
		}
		return id
	}
	runtime := f.Runtime(t, "settings", testutil.Cols{"workspace_id": ws})
	agent := f.Agent(t, "test", runtime, testutil.Cols{"workspace_id": ws})
	if err := h.Queries.AddAgentMcpServer(t.Context(), db.AddAgentMcpServerParams{AgentID: u(agent), ServerID: u(mid)}); err != nil {
		t.Fatal(err)
	}
	f.Cleanup(t, "DELETE FROM agent_mcp_server WHERE agent_id=$1", agent)
	direct, err := h.Queries.ListEnabledAgentMcpServers(t.Context(), u(agent))
	if err != nil || len(direct) != 0 {
		t.Fatal("relay MCP leaked into direct claim", err)
	}
	broker, err := h.Queries.ListEnabledAgentRelayMcpServers(t.Context(), db.ListEnabledAgentRelayMcpServersParams{AgentID: u(agent), WorkspaceID: u(ws)})
	if err != nil || len(broker) != 1 {
		t.Fatal("relay MCP missing from broker claim", err)
	}
	call("DELETE", mcpPath, nil, 204, nil)
	var git map[string]any
	create := map[string]any{"provider": "gitlab", "instance_url": "https://git.example.test", "relay_id": foreign, "auth_mode": "personal"}
	call("POST", "/vcs/connections", create, 400, nil)
	create["relay_id"] = station
	call("POST", "/vcs/connections", create, 200, &git)
	id := git["id"].(string)
	path := "/vcs/connections/" + id
	f.Cleanup(t, "DELETE FROM vcs_connection WHERE id=$1", id)
	member := f.User(t, "Member", uuid.NewString()+"@example.test")
	f.Member(t, ws, member, "member")
	memberToken, err := generateTestJWT(member, "member@example.test", "Member")
	if err != nil {
		t.Fatal(err)
	}
	task := f.Task(t, agent, testutil.Cols{"status": "running", "runtime_id": runtime, "dispatched_at": testutil.Raw("now()")})
	machineToken := "mat_" + uuid.NewString()
	f.Exec(t, `INSERT INTO task_token(token_hash, task_id, agent_id, workspace_id, user_id, expires_at) VALUES ($1,$2,$3,$4,$5,now() + interval '10 minutes')`, auth.HashToken(machineToken), task, agent, ws, testUserID)
	f.Cleanup(t, "DELETE FROM task_token WHERE task_id=$1", task)
	serverPath := "/servers/" + uuid.NewString()
	for _, actor := range []struct {
		token  string
		status int
	}{{"", 401}, {memberToken, 403}, {machineToken, 403}} {
		bearer = actor.token
		call("POST", "/servers/test", nil, actor.status, nil)
		call("POST", serverPath+"/test", nil, actor.status, nil)
		call("POST", "/servers", nil, actor.status, nil)
		call("POST", "/vcs/connections", create, actor.status, nil)
		call("PUT", path, map[string]any{"relay_id": station}, actor.status, nil)
		call("DELETE", path, nil, actor.status, nil)
	}
	bearer = testToken
	call("GET", path+"/projects", nil, 403, nil)
	call("PUT", path, map[string]any{"relay_id": foreign}, 400, nil)
	call("PUT", path, map[string]any{"auth_mode": "fixed"}, 400, nil)
	call("PUT", path, map[string]any{"auth_mode": "fixed", "access_token": "fixture"}, 204, nil)
	call("GET", path+"/projects", nil, 502, nil)
	call("PUT", path, map[string]any{"relay_id": nil}, 204, nil)
	call("GET", path+"/projects", nil, 404, nil)
	call("DELETE", path, nil, 204, nil)
	call("GET", path+"/projects", nil, 404, nil)
	call("DELETE", "/relays/"+station, nil, 204, nil)
	call("POST", "/vcs/connections", create, 400, nil)
}
