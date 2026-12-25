//go:build linux || windows

package relayclient

import (
	"testing"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func syncRequest() relayprotocol.Request {
	return relayprotocol.Request{
		ResourceID:    "8e4a2f5a-64fa-4277-bac4-147bb097660a",
		Kind:          relayprotocol.KBSyncKind,
		Operation:     "spaces",
		Provider:      relayprotocol.ProviderOnes,
		Auth:          relayprotocol.Auth{Mode: "personal", PAT: "tok-abc"},
		ContentLength: 2,
	}
}

// A native sync read names a knowledge base provider, so the code host
// provider gate must not turn it into a denied call.
func TestValidCallAuthAcceptsANativeSyncRead(t *testing.T) {
	adapter := resource{Kind: "mcp", ID: "8e4a2f5a-64fa-4277-bac4-147bb097660a", Adapter: "ones-wiki"}
	for _, provider := range []string{relayprotocol.ProviderOnes, relayprotocol.ProviderConflue} {
		req := syncRequest()
		req.Provider = provider
		if !validCallAuth(adapter, req, req.Auth) {
			t.Fatalf("%s sync read must reach the site", provider)
		}
	}
	req := syncRequest()
	req.Auth = relayprotocol.Auth{Mode: "personal", Username: "u", Secret: "p"}
	if !validCallAuth(adapter, req, req.Auth) {
		t.Fatal("a sync read on the member's domain account must reach the site")
	}
}

func TestValidCallAuthRefusesAMalformedSyncRead(t *testing.T) {
	adapter := resource{Kind: "mcp", ID: "8e4a2f5a-64fa-4277-bac4-147bb097660a", Adapter: "ones-wiki"}
	cases := map[string]func(*relayprotocol.Request){
		"unknown provider":  func(r *relayprotocol.Request) { r.Provider = "gitea" },
		"unknown operation": func(r *relayprotocol.Request) { r.Operation = "rpc" },
		"empty body":        func(r *relayprotocol.Request) { r.ContentLength = 0 },
		"extra headers":     func(r *relayprotocol.Request) { r.Auth.Headers = map[string]string{"X-Token": "x"} },
	}
	for name, mutate := range cases {
		req := syncRequest()
		mutate(&req)
		if validCallAuth(adapter, req, req.Auth) {
			t.Fatalf("%s must be refused", name)
		}
	}
}

// The code host gate this replaced stays in force.
func TestValidCallAuthStillRefusesACodeHostProviderOffGit(t *testing.T) {
	adapter := resource{Kind: "mcp", ID: "8e4a2f5a-64fa-4277-bac4-147bb097660a", Adapter: "gitea"}
	req := relayprotocol.Request{
		ResourceID:    "8e4a2f5a-64fa-4277-bac4-147bb097660a",
		Kind:          "mcp",
		Operation:     "rpc",
		Provider:      "gitea",
		Auth:          relayprotocol.Auth{Mode: "personal", PAT: "tok-abc"},
		ContentLength: 2,
	}
	if validCallAuth(adapter, req, req.Auth) {
		t.Fatal("a gitea provider must not ride an MCP call")
	}
}
