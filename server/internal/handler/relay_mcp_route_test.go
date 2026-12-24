package handler

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestMCPRelayReadOnly(t *testing.T) {
	for _, tc := range []struct {
		adapter, method, tool string
		read                  bool
	}{
		{"", "initialize", "", true},
		{"", "tools/list", "", true},
		{"", "tools/call", "get_issue_details", false},
		{"ones", "tools/call", "query_issues_by_onesql", true},
		{"ones", "tools/call", "get_issue_details", true},
		{"ones", "tools/call", "get_and_update", false},
		{"ones-wiki", "tools/call", "wiki_read_page_tree", true},
		{"ones-wiki", "tools/call", "wiki_operation_status", false},
		{"ones-wiki", "tools/call", "wiki_resume_upload", false},
		{"ones-wiki", "tools/call", "wiki_edit_page", false},
		{"confluence", "tools/call", "confluence_get_page", true},
		{"confluence", "tools/call", "confluence_update_page", false},
		{"sonarqube", "tools/call", "search_sonar_issues_in_projects", true},
		{"sonarqube", "tools/call", "change_sonar_issue_status", false},
		{"sonarqube", "tools/call", "change_security_hotspot_status", false},
		{"nexus", "tools/call", "search_components", true},
		{"nexus", "tools/call", "download_asset", true},
		{"nexus", "tools/call", "delete_asset", false},
		{"ones", "tools/call", "wiki_read_page", false},
	} {
		call := mcpRelayCall{method: tc.method, tool: tc.tool}
		if call.readOnly(tc.adapter) != tc.read {
			t.Errorf("%s %s %s: want read-only=%t", tc.adapter, tc.method, tc.tool, tc.read)
		}
	}
}

// Run this after the primary station disconnects, using a real task credential.
func testMCPRelayFallback(t *testing.T, primary, primaryHash, resource, bearer string) {
	ctx := t.Context()
	hash := auth.HashToken(uuid.NewString())
	backup := dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "MCP backup", "platform": "linux", "credential_hash": hash})
	dbfx.Exec(t, "UPDATE workspace_relay SET session_id=NULL WHERE workspace_id=$1 AND id=$2", testWorkspaceID, primary)
	dbfx.Exec(t, "UPDATE workspace_mcp_server SET relay_fallback_ids=ARRAY[$3::uuid] WHERE workspace_id=$1 AND id=$2", testWorkspaceID, resource, backup)
	dbfx.Cleanup(t, "UPDATE workspace_mcp_server SET relay_fallback_ids='{}' WHERE workspace_id=$1 AND id=$2", testWorkspaceID, resource)
	dbfx.Exec(t, "DELETE FROM workspace_relay_pool WHERE workspace_id=$1", testWorkspaceID)
	dbfx.Exec(t, "INSERT INTO workspace_relay_pool (workspace_id, primary_relay_id, backup_relay_ids) VALUES ($1,$2,ARRAY[$3::uuid])", testWorkspaceID, primary, backup)
	dbfx.Cleanup(t, "DELETE FROM workspace_relay_pool WHERE workspace_id=$1", testWorkspaceID)
	store := testHandler.PoissonAccounts
	dbfx.Cleanup(t, "DELETE FROM user_poisson_service_token WHERE user_id=$1", testUserID)
	for station, token := range map[string]string{primary: "primary-token", backup: "backup-token"} {
		if err := store.SetToken(ctx, testUserID, "mcp:"+station+":ones", "test-member", token); err != nil {
			t.Fatal(err)
		}
	}
	exchange := relayTestCall(t, backup, hash)
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"`+backup+`":[]}`)
	if w := postTestRelayMCP(resource, bearer); w.Code != http.StatusBadGateway {
		t.Fatalf("denied backup was selectable: %d", w.Code)
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{}`)
	// A live station can still lose contact with the upstream service.
	// Complete the first exchange before servicing the second station.
	first := relayTestCall(t, primary, primaryHash)
	tool := func(name string) func() *httptest.ResponseRecorder {
		return func() *httptest.ResponseRecorder {
			body := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"` + name + `","arguments":{}}}`
			req := withURLParam(httptest.NewRequestWithContext(ctx, "POST", relayTestOrigin+"/api/relay/mcp/"+resource, strings.NewReader(body)), "resourceID", resource)
			req.Header.Set("Authorization", bearer)
			w := httptest.NewRecorder()
			testHandler.RelayMCP(w, req)
			return w
		}
	}
	read := tool("get_issue_details")
	if w, _ := first(resource, read, 403, `{}`); w.Code != http.StatusForbidden {
		t.Fatal("a station refusal must stop a read")
	}
	result := make(chan *httptest.ResponseRecorder, 1)
	_, from := first(resource, func() *httptest.ResponseRecorder {
		go func() { result <- read() }()
		return httptest.NewRecorder()
	}, 502, `{}`)
	w, to := exchange(resource, func() *httptest.ResponseRecorder { return <-result }, 200, `{"jsonrpc":"2.0","id":1,"result":{}}`)
	if w.Code != 200 || from.Auth.Token != "primary-token" || to.Auth.Token != "backup-token" {
		t.Fatalf("read did not switch safely between live stations: %d", w.Code)
	}
	if w, _ := exchange(resource, tool("update_issue"), 502, `{}`); w.Code != http.StatusBadGateway {
		t.Fatal("a failed write must not be replayed")
	}
	dbfx.Exec(t, "UPDATE workspace_relay SET session_id=NULL WHERE workspace_id=$1 AND id=$2", testWorkspaceID, primary)
	settings := func(method string, handler http.HandlerFunc) func() *httptest.ResponseRecorder {
		return func() *httptest.ResponseRecorder {
			req := withURLParams(httptest.NewRequest(method, relayTestOrigin+"/", nil), "id", testWorkspaceID, "serverId", resource)
			req.Header.Set("X-User-ID", testUserID)
			w := httptest.NewRecorder()
			handler(w, req)
			return w
		}
	}
	for _, tc := range []struct {
		name string
		call func() *httptest.ResponseRecorder
		resp string
	}{
		{"probe", settings("POST", testHandler.TestWorkspaceMcpServer), `{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}}`},
		{"tools", settings("GET", testHandler.ListWorkspaceMcpTools), `{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}`},
		{"task", read, `{"jsonrpc":"2.0","id":1,"result":{}}`},
	} {
		w, req := exchange(resource, tc.call, 200, tc.resp)
		if w.Code != 200 || req.Auth.Username != "test-member" || req.Auth.Secret != "fixture-secret" || req.Auth.Token != "backup-token" || req.Auth.PAT != "" {
			t.Fatalf("%s did not use the selected station's personal credentials: %d", tc.name, w.Code)
		}
	}
	// Promoting the backup must re-check the target policy and must not
	// move the original grant, even for a task issued before promotion.
	views, err := testHandler.routingResources(ctx, parseUUID(testWorkspaceID))
	if err != nil {
		t.Fatal(err)
	}
	var current routeSettings
	for _, v := range views {
		if v.Resource == resource {
			current = v.routeSettings
		}
	}
	promote := func(want int) {
		t.Helper()
		body := struct {
			routeSettings
			Promote string `json:"promote_id"`
		}{current, backup}
		req := withURLParam(newRequest("PUT", relayTestOrigin+"/", body), "id", testWorkspaceID)
		req.TLS = httptest.NewRequest("GET", relayTestOrigin, nil).TLS
		req.Header.Set("X-User-ID", testUserID)
		rec := httptest.NewRecorder()
		testHandler.RelayRouting(rec, req)
		if rec.Code != want {
			t.Fatalf("promote: got %d, want %d", rec.Code, want)
		}
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"`+backup+`":[]}`)
	promote(400)
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{}`)
	promote(200)
	service := onesService(primary, resource)
	if err := store.BindToken(ctx, testUserID, service, "test-member", "fixture-secret", "bound-grant"); err != nil {
		t.Fatal(err)
	}
	if w := postTestRelayMCP(resource, bearer); w.Code != http.StatusBadGateway {
		t.Fatalf("a station-bound grant must stay on its offline station: %d", w.Code)
	}
	// A successful pinned call must update only its own station's health.
	pinned := relayTestCall(t, primary, primaryHash)
	w, bound := pinned(resource, read, 200, `{"jsonrpc":"2.0","id":1,"result":{}}`)
	if w.Code != 200 || bound.Auth.PAT != "bound-grant" || bound.Auth.Secret != "" {
		t.Fatal("grant did not stay on primary")
	}
	routes, err := testHandler.routingResources(ctx, parseUUID(testWorkspaceID))
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, route := range routes {
		if route.Resource == resource && route.Kind == "mcp" {
			found = true
			if route.Primary != backup || route.Bound != primary || route.LastUsed == nil || route.LastUsed.ID != primary || len(route.Health) != 2 || route.Health[1].ID != primary || route.Health[0].Status != "healthy" || route.Health[1].Status != "healthy" {
				t.Fatalf("incomplete station health: %+v", route.Health)
			}
		}
	}
	if !found {
		t.Fatal("missing tool service")
	}
	if _, err := store.StrictToken(ctx, testUserID, service, "another-member"); !errors.Is(err, poissonaccount.ErrUnavailable) {
		t.Fatal("stale personal grant treated as an absent token")
	}
	dbfx.Exec(t, "UPDATE user_poisson_service_token SET sealed_token=$3 WHERE user_id=$1 AND service=$2", testUserID, service, []byte("invalid"))
	if w := postTestRelayMCP(resource, bearer); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("unreadable station grant must not use a domain login: %d", w.Code)
	}
}
