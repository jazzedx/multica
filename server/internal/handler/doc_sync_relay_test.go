package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestDocSyncFollowsWorkspaceService(t *testing.T) {
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "{}")
	withVCSBox(t)
	sessions := testHandler.RelaySessions
	testHandler.RelaySessions = relay.NewSessions(testPool)
	t.Cleanup(func() { testHandler.RelaySessions = sessions })
	hash := auth.HashToken(uuid.NewString())
	newStation := func(name, hash string) string {
		return dbfx.Insert(t, "workspace_relay", testutil.Cols{
			"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": name,
			"platform": "linux", "credential_hash": hash,
		})
	}
	station := newStation("current station", hash)
	const config = `{"type":"relay-adapter","adapter":"ones-wiki"}`
	service := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{
		"workspace_id": testWorkspaceID, "relay_id": station, "name": "wiki-" + uuid.NewString(),
		"personal_auth": true, "config": config,
	})
	token := uuid.NewString()
	sealed, err := testHandler.sealVCSSecret(token)
	if err != nil {
		t.Fatal(err)
	}
	// A legacy row may name a station that has already been removed.
	id := dbfx.Insert(t, "doc_sync_source", testutil.Cols{
		"workspace_id": testWorkspaceID, "provider": "ones", "name": "sync test", "connection": "relay",
		"relay_id": uuid.NewString(), "mcp_server_id": service, "created_by_type": "member",
		"created_by_id": testUserID, "pat_sealed": sealed, "pat_team": "team", "remote_space": "space",
	})
	req := func(method string) *http.Request {
		r := httptest.NewRequest(method, "/api/docs/sync/sources", nil)
		r.Header.Set("X-User-ID", testUserID)
		r.Header.Set("X-Workspace-ID", testWorkspaceID)
		return withURLParam(r, "id", id)
	}
	list := httptest.NewRecorder()
	testHandler.ListDocSyncSources(list, req(http.MethodGet))
	var result struct {
		Sources []DocSyncSourceResponse `json:"sources"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	var current string
	for _, row := range result.Sources {
		if row.ID == id {
			current = row.RelayID
		}
	}
	if current != station {
		t.Fatalf("source reports relay %q, want %q", current, station)
	}
	tree := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		testHandler.ListDocSyncSourceTree(w, req(http.MethodPost))
		return w
	}
	check := func(station, hash string) {
		t.Helper()
		exchange := relayTestCall(t, station, hash)
		w, call := exchange(service, tree, 200, `{"nodes":[{"id":"leaf","title":"Page"}]}`)
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"leaf"`) || strings.Contains(w.Body.String(), token) {
			t.Fatalf("unexpected response to the tree read, status %d", w.Code)
		}
		if call.Kind != wire.KBSyncKind || call.Adapter != "ones-wiki" || call.Auth.PAT != token {
			t.Fatal("tree did not use the authorized service with its stored credential")
		}
	}
	check(station, hash)
	nextHash := auth.HashToken(uuid.NewString())
	next := newStation("replacement station", nextHash)
	dbfx.Exec(t, "UPDATE workspace_mcp_server SET relay_id=$2 WHERE id=$1", service, next)
	check(next, nextHash)

	// Reject changes to the trust boundary before opening a data connection.
	row, ok := testHandler.docSyncSource(httptest.NewRecorder(), req(http.MethodGet))
	if !ok {
		t.Fatal("load source")
	}
	source, err := testHandler.docSyncSourceFromRow(row)
	if err != nil {
		t.Fatal(err)
	}
	refuse := func(reason string) {
		t.Helper()
		if _, err := testHandler.docSyncRemote(t.Context(), source); err == nil {
			t.Fatalf("%s should invalidate the route", reason)
		}
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"`+next+`":[]}`)
	refuse("denied personal access")
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "{}")
	dbfx.Exec(t, "UPDATE workspace_mcp_server SET personal_auth=false WHERE id=$1", service)
	refuse("shared account")
	dbfx.Exec(t, "UPDATE workspace_mcp_server SET personal_auth=true, config=$2 WHERE id=$1", service, `{"type":"relay-adapter","adapter":"confluence"}`)
	refuse("different provider")
	dbfx.Exec(t, "UPDATE workspace_mcp_server SET config=$2 WHERE id=$1", service, config)
	source.WorkspaceID = uuid.NewString()
	refuse("other workspace")
	source.WorkspaceID = testWorkspaceID
	dbfx.Exec(t, "UPDATE workspace_relay SET revoked_at=now(), credential_hash=NULL, session_id=NULL WHERE id=$1", next)
	refuse("revoked relay")
	dbfx.Exec(t, "DELETE FROM workspace_mcp_server WHERE id=$1", service)
	refuse("deleted service")
}

func TestDocSyncCreationKeepsOnlyTheService(t *testing.T) {
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "{}")
	withVCSBox(t)
	sessions := testHandler.RelaySessions
	testHandler.RelaySessions = relay.NewSessions(testPool)
	t.Cleanup(func() { testHandler.RelaySessions = sessions })
	ws := dbfx.Workspace(t, "Wiki", "sync-"+uuid.NewString())
	dbfx.Member(t, ws, testUserID, "owner")
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{
		"id": uuid.NewString(), "workspace_id": ws, "name": "station", "platform": "linux", "credential_hash": auth.HashToken(uuid.NewString()),
	})
	service := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{
		"workspace_id": ws, "relay_id": station, "name": "wiki", "personal_auth": true,
		"config": `{"type":"relay-adapter","adapter":"ones-wiki"}`,
	})
	for _, mode := range []string{"relay", "direct"} {
		input := CreateDocSyncSourceRequest{
			Name: "Wiki", Provider: "ones", Connection: mode, MCPServerID: service,
			RemoteSpace: "space", RemoteSelection: []string{"page"}, Team: "team", Token: uuid.NewString(),
		}
		body, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/docs/sync/sources", strings.NewReader(string(body)))
		req.Header.Set("X-Workspace-ID", ws)
		req.Header.Set("X-User-ID", testUserID)
		w := httptest.NewRecorder()
		testHandler.CreateDocSyncSource(w, req)
		var result DocSyncSourceResponse
		if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.ID == "" {
			t.Fatalf("create %s returned %d", mode, w.Code)
		}
		t.Cleanup(func() { dbfx.Exec(t, "DELETE FROM doc_sync_source WHERE id=$1 AND workspace_id=$2", result.ID, ws) })
		if dbfx.Count(t, "SELECT count(*) FROM doc_sync_source WHERE id=$1 AND workspace_id=$2 AND relay_id IS NULL AND (mcp_server_id IS NOT NULL)=$3", result.ID, ws, mode == "relay") != 1 {
			t.Fatalf("%s persisted an incorrect connection", mode)
		}
		if mode == "relay" && (result.RelayID != station || result.MCPServerID != service) {
			t.Fatal("incorrect service in response")
		}
		if mode == "direct" && (result.RelayID != "" || result.MCPServerID != "") {
			t.Fatal("direct source exposed a relay")
		}
	}
}
