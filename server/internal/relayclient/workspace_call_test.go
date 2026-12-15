//go:build linux || windows

package relayclient

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// defaultStation is a station whose operator never edited resources.json: it
// registered, and nothing else.
func defaultStation(t *testing.T, manifest string) *calls {
	t.Helper()
	c := New(t.TempDir())
	dir, err := openRelayDirectory(c.directory, true)
	if err != nil {
		t.Fatal(err)
	}
	dir.Close()
	if manifest != "" {
		if err := os.WriteFile(filepath.Join(c.directory, "resources.json"), []byte(manifest), 0600); err != nil {
			t.Fatal(err)
		}
	}
	state, err := c.newCalls(identity{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(state.http.CloseIdleConnections)
	if state.workspaceHTTP != nil {
		t.Cleanup(state.workspaceHTTP.CloseIdleConnections)
	}
	return state
}

func workspaceMCPInvocation() (relayprotocol.Invoke, relayprotocol.Request) {
	i := relayprotocol.Invoke{Kind: "mcp", Operation: "rpc", ResourceID: "20000000-0000-4000-a000-000000000002"}
	req := relayprotocol.Request{Kind: "mcp", Operation: "rpc", ResourceID: i.ResourceID, Target: "https://mcp.example.com/mcp", ContentLength: 32, Auth: relayprotocol.Auth{Mode: "fixed", Headers: map[string]string{"Authorization": "Bearer fixture"}}}
	return i, req
}

// A workspace MCP server works on a registered station without the operator
// listing it: the workspace configured the target, and the call itself bounds
// what it may reach.
func TestWorkspaceDefinedMcpRunsWithoutAManifestEntry(t *testing.T) {
	state := defaultStation(t, "")
	i, req := workspaceMCPInvocation()
	r, ok := state.resourceFor(i, req)
	if !ok {
		t.Fatal("a workspace-defined MCP server was refused")
	}
	if r.Kind != "mcp" || !r.workspace || r.Target != req.Target {
		t.Fatalf("unexpected resource %+v", r)
	}
	if !r.allowsTool("any_tool") {
		t.Fatal("a workspace-defined MCP server must offer the tools it serves")
	}
}

// A workspace-defined server keeps the same bounds a manifest entry has: a
// plain HTTPS endpoint, replayable headers only, and no code-host fields.
func TestWorkspaceDefinedMcpRejectsMalformedCalls(t *testing.T) {
	state := defaultStation(t, "")
	for _, tc := range []struct {
		name   string
		change func(*relayprotocol.Request)
	}{
		{"plain http", func(r *relayprotocol.Request) { r.Target = "http://mcp.example.com/mcp" }},
		{"credential in url", func(r *relayprotocol.Request) { r.Target = "https://user@mcp.example.com/mcp" }},
		{"query in url", func(r *relayprotocol.Request) { r.Target = "https://mcp.example.com/mcp?host=other" }},
		{"repository", func(r *relayprotocol.Request) { r.Repository = "group/project" }},
		{"secret without personal mode", func(r *relayprotocol.Request) { r.Auth.Secret = "fixture" }},
		{"unknown adapter", func(r *relayprotocol.Request) {
			r.Target, r.Adapter = "", "custom"
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			i, req := workspaceMCPInvocation()
			tc.change(&req)
			if _, ok := state.resourceFor(i, req); ok {
				t.Fatal("malformed workspace MCP call was admitted")
			}
		})
	}
}

// A built-in adapter works the same way: the workspace picks the service, and
// the station runs its own bundled adapter.
func TestWorkspaceDefinedMcpAdapterRunsWithoutAManifestEntry(t *testing.T) {
	state := defaultStation(t, "")
	i, req := workspaceMCPInvocation()
	req.Target, req.Adapter = "", "ones"
	req.Auth = relayprotocol.Auth{Mode: "personal", Username: "reader", Secret: "fixture"}
	r, ok := state.resourceFor(i, req)
	if ok && (r.Python == "" || r.BundleDir == "") {
		t.Fatalf("adapter resource without a bundled interpreter: %+v", r)
	}
	if !ok {
		// A station without Python on PATH cannot run an adapter; the same
		// station refuses a manifest adapter at startup for the same reason.
		t.Skip("no Python interpreter on PATH for the bundled adapter")
	}
}

// A native knowledge-base read names the workspace's own source and site, and
// stays on this deployment's site for the provider.
func TestWorkspaceDefinedKBSyncRunsWithoutAManifestEntry(t *testing.T) {
	state := defaultStation(t, "")
	i := relayprotocol.Invoke{Kind: relayprotocol.KBSyncKind, Operation: "spaces", ResourceID: "20000000-0000-4000-a000-000000000003"}
	req := relayprotocol.Request{Kind: relayprotocol.KBSyncKind, Operation: "spaces", ResourceID: i.ResourceID, Adapter: "confluence", Provider: relayprotocol.ProviderConflue, ContentLength: 2, Auth: relayprotocol.Auth{Mode: "personal", Username: "reader", Secret: "fixture"}}
	if _, ok := state.resourceFor(i, req); !ok {
		t.Fatal("a workspace-defined knowledge-base source was refused")
	}
	req.Target = "https://wiki.elsewhere.example"
	if _, ok := state.resourceFor(i, req); ok {
		t.Fatal("a sync read must not choose its own site")
	}
}

// Turning the setting off still refuses every workspace connection, and the
// server can name the setting instead of a stale station.
func TestWorkspaceConnectionsOffRefusesMcpAndSync(t *testing.T) {
	state := defaultStation(t, `{"trust_workspace_connections":false}`)
	i, req := workspaceMCPInvocation()
	if _, ok := state.resourceFor(i, req); ok {
		t.Fatal("a disabled station admitted a workspace MCP server")
	}
	if !state.workspaceConnectionsDisabled(i, req) {
		t.Fatal("an MCP refusal was not reported as the workspace connection setting")
	}
	kb := relayprotocol.Invoke{Kind: relayprotocol.KBSyncKind, Operation: "spaces", ResourceID: i.ResourceID}
	known := relayprotocol.Request{Kind: relayprotocol.KBSyncKind, Operation: "spaces", ResourceID: i.ResourceID, Adapter: "confluence", Provider: relayprotocol.ProviderConflue, ContentLength: 2, Auth: relayprotocol.Auth{Mode: "personal", Username: "reader", Secret: "fixture"}}
	if _, ok := state.resourceFor(kb, known); ok {
		t.Fatal("a disabled station admitted a sync read")
	}
	if !state.workspaceConnectionsDisabled(kb, known) {
		t.Fatal("a sync refusal was not reported as the workspace connection setting")
	}
}

// An entry the operator did write still wins, so a station can keep a target
// with a narrower tool list than the workspace would grant itself.
func TestManifestEntryStillNarrowsAWorkspaceMcpServer(t *testing.T) {
	state := defaultStation(t, `{"resources":[{"id":"20000000-0000-4000-a000-000000000002","kind":"mcp","target":"https://mcp.example.com/mcp","tools":["approved"]}]}`)
	i, req := workspaceMCPInvocation()
	r, ok := state.resourceFor(i, req)
	if !ok {
		t.Fatal("the configured MCP resource was refused")
	}
	if r.allowsTool("any_tool") || !r.allowsTool("approved") {
		t.Fatalf("manifest tool list did not apply: %+v", r.Tools)
	}
}
