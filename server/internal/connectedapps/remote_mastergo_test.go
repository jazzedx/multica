package connectedapps

import "testing"

func TestBuiltinRemoteAppsIncludesMasterGo(t *testing.T) {
	var app RemoteApp
	for _, candidate := range BuiltinRemoteApps {
		if candidate.Slug == "mastergo" {
			app = candidate
		}
	}
	if app.Slug != "mastergo" || app.Name != "MasterGo" || app.Category != "design" {
		t.Fatalf("mastergo remote app = %+v", app)
	}
	if app.Endpoint != "https://mastergo.com/mcp/xf/sse" {
		t.Errorf("endpoint = %q", app.Endpoint)
	}
	if app.resourceEndpoint() != "https://mastergo.com/mcp" {
		t.Errorf("resourceEndpoint = %q, want the advertised base resource", app.resourceEndpoint())
	}
	scopes := app.oauthScopes([]string{"mcp:connect"})
	if len(scopes) != 2 || scopes[0] != "mcp:connect" || scopes[1] != "offline_access" {
		t.Errorf("scopes = %v, want mcp:connect offline_access", scopes)
	}
	curated, ok := Curated("mastergo")
	if !ok || curated.Name != "MasterGo" || curated.Scope != ScopeTeam {
		t.Fatalf("curated mastergo = %+v, ok=%v", curated, ok)
	}
	for _, tool := range []string{
		"MCP__GETDESIGNSECTIONS", "MCP__GETPAGELAYERS", "MCP__GETDSL", "MCP__EXTRACTSVG",
		"MCP__GETEXPORTLIST", "MCP__GETEXPORTASSETS", "MCP__RENDERLAYERS", "MCP__GETVERSION",
	} {
		if got := Classify("mastergo", tool, nil); got != ClassRead {
			t.Errorf("Classify(mastergo, %q) = %q, want read", tool, got)
		}
	}
}
