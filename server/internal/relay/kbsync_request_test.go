package relay

import "testing"

// A native sync read names a knowledge base provider rather than a code host;
// the gitlab provider gate must not reject it.
func kbSyncRequest() Request {
	return Request{
		ResourceID:    "8e4a2f5a-64fa-4277-bac4-147bb097660a",
		Kind:          "kbsync",
		Operation:     "spaces",
		Provider:      "ones",
		Auth:          Auth{Mode: "personal", PAT: "tok-abc"},
		ContentLength: 2,
	}
}

func TestValidRequestAcceptsANativeSyncRead(t *testing.T) {
	for _, provider := range []string{"ones", "confluence"} {
		request := kbSyncRequest()
		request.Provider = provider
		if !validRequest(request) {
			t.Fatalf("%s sync read must be accepted", provider)
		}
	}
	for _, operation := range []string{"teams", "spaces", "tree", "page", "asset"} {
		request := kbSyncRequest()
		request.Operation = operation
		if !validRequest(request) {
			t.Fatalf("%s sync read must be accepted", operation)
		}
	}
	request := kbSyncRequest()
	request.Auth = Auth{Mode: "personal"}
	if !validRequest(request) {
		t.Fatal("a sync read on the member's domain account must be accepted")
	}
}

func TestValidRequestRefusesASyncReadOutsideItsProviders(t *testing.T) {
	for _, provider := range []string{"", "gitea", "forgejo", "gitlab"} {
		request := kbSyncRequest()
		request.Provider = provider
		if validRequest(request) {
			t.Fatalf("provider %q must not serve a sync read", provider)
		}
	}
	request := kbSyncRequest()
	request.Operation = "rpc"
	if validRequest(request) {
		t.Fatal("an MCP operation must not ride a sync kind")
	}
	request = kbSyncRequest()
	request.ContentLength = 0
	if validRequest(request) {
		t.Fatal("a sync read needs its argument body")
	}
	request = kbSyncRequest()
	request.Auth.Headers = map[string]string{"X-Token": "x"}
	if validRequest(request) {
		t.Fatal("a sync read carries no extra headers")
	}
}

// A code host provider stays invalid where it was invalid before this call.
func TestValidRequestStillRefusesACodeHostProviderOffGitlab(t *testing.T) {
	request := Request{
		ResourceID:    "8e4a2f5a-64fa-4277-bac4-147bb097660a",
		Kind:          "mcp",
		Operation:     "rpc",
		Provider:      "gitea",
		Auth:          Auth{Mode: "personal", PAT: "tok-abc"},
		ContentLength: 2,
	}
	if validRequest(request) {
		t.Fatal("a gitea provider must not ride an MCP call")
	}
}
