//go:build linux || windows

package relayclient

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// syncFixture serves the upstream endpoints a native sync reads.
func syncFixture(t *testing.T) (*httptest.Server, *http.Client) {
	t.Helper()
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" && r.Header.Get("x-acs-dingtalk-access-token") == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/openapi/v2/account/teams":
			io.WriteString(w, `{"teams":[{"uuid":"team-1","name":"研发团队"}]}`)
		case "/openapi/v2/wiki/spaces":
			io.WriteString(w, `{"spaces":[{"id":"s1","title":"研发","homePageID":"p1"}]}`)
		case "/openapi/v2/wiki/spaces/s1/pages":
			io.WriteString(w, `{"pages":[{"id":"p1","title":"根","parentID":"s1"}]}`)
		case "/rest/api/space":
			io.WriteString(w, `{"results":[{"key":"RD","name":"R&D"}]}`)
		case "/rest/api/user/current":
			io.WriteString(w, `{"username":"reader"}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(server.Close)
	return server, server.Client()
}

func TestRunKBSyncReadsThroughTheStationCredential(t *testing.T) {
	server, client := syncFixture(t)
	r := resource{ID: "01a2741d-2b89-7517-bb29-5804ac1be66c", Kind: "mcp", Adapter: "confluence", Target: server.URL}
	body := `{"team":"team-1"}`
	res, err := runKBSync(context.Background(), client, r, relayprotocol.Request{
		Kind: relayprotocol.KBSyncKind, Operation: "spaces", Provider: relayprotocol.ProviderOnes,
		Adapter: "ones-wiki", ContentLength: int64(len(body)), Auth: relayprotocol.Auth{Mode: "personal", PAT: "ones-key"},
	}, relayprotocol.Auth{Mode: "personal", PAT: "ones-key"}, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	var reply struct {
		Spaces []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"spaces"`
	}
	if json.Unmarshal(data, &reply) != nil || len(reply.Spaces) != 1 || reply.Spaces[0].ID != "s1" || reply.Spaces[0].Name != "研发" {
		t.Fatalf("reply = %s", data)
	}
}

// A sync source may name its own endpoint, so the call's site wins over the
// station's configured target.
func TestRunKBSyncPrefersTheCallSite(t *testing.T) {
	server, client := syncFixture(t)
	r := resource{ID: "01a2741d-2b89-7517-bb29-5804ac1be66c", Kind: "mcp", Adapter: "ones-wiki", Target: "https://unused.example.test"}
	body := `{"team":"team-1","site":"` + server.URL + `"}`
	res, err := runKBSync(context.Background(), client, r, relayprotocol.Request{
		Kind: relayprotocol.KBSyncKind, Operation: "spaces", Provider: relayprotocol.ProviderOnes,
		Adapter: "ones-wiki", ContentLength: int64(len(body)), Auth: relayprotocol.Auth{Mode: "personal", PAT: "ones-key"},
	}, relayprotocol.Auth{Mode: "personal", PAT: "ones-key"}, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", res.StatusCode)
	}
}

func TestRunKBSyncRejectsCallsItCannotServe(t *testing.T) {
	r := resource{Kind: "mcp", Adapter: "ones-wiki"}
	cases := []struct {
		name string
		req  relayprotocol.Request
	}{
		{"unknown operation", relayprotocol.Request{Kind: relayprotocol.KBSyncKind, Operation: "delete", Provider: relayprotocol.ProviderOnes, ContentLength: 2, Auth: relayprotocol.Auth{Mode: "personal", PAT: "k"}}},
		{"unknown provider", relayprotocol.Request{Kind: relayprotocol.KBSyncKind, Operation: "tree", Provider: "gitlab", ContentLength: 2, Auth: relayprotocol.Auth{Mode: "personal", PAT: "k"}}},
		{"fixed credential", relayprotocol.Request{Kind: relayprotocol.KBSyncKind, Operation: "tree", Provider: relayprotocol.ProviderOnes, ContentLength: 2, Auth: relayprotocol.Auth{Mode: "fixed"}}},
	}
	for _, test := range cases {
		if _, err := runKBSync(context.Background(), nil, r, test.req, test.req.Auth, strings.NewReader(`{}`)); !errors.Is(err, errInvalid) {
			t.Fatalf("%s: err = %v, want errInvalid", test.name, err)
		}
	}
}

func TestAdapterResourceAcceptsNativeSync(t *testing.T) {
	adapter := resource{ID: "01a2741d-2b89-7517-bb29-5804ac1be66c", Kind: "mcp", Adapter: "ones-wiki"}
	if !adapter.accepts(relayprotocol.Invoke{Kind: relayprotocol.KBSyncKind, ResourceID: adapter.ID, Operation: "tree"}) {
		t.Fatal("an adapter resource must serve a native sync read")
	}
	plain := resource{ID: "01a2741d-2b89-7517-bb29-5804ac1be66c", Kind: "mcp"}
	if plain.accepts(relayprotocol.Invoke{Kind: relayprotocol.KBSyncKind, ResourceID: plain.ID, Operation: "tree"}) {
		t.Fatal("a plain MCP resource has no site to sync from")
	}
	if adapter.accepts(relayprotocol.Invoke{Kind: relayprotocol.KBSyncKind, ResourceID: adapter.ID, Operation: "delete"}) {
		t.Fatal("an unknown sync read must be refused")
	}
}

// A refused sync read must say what it refused: a plain 502 made a source with
// no personal access token read as "the knowledge base is unavailable".
func TestKBSyncFailureKeepsItsReason(t *testing.T) {
	r := resource{Kind: "mcp", Adapter: "ones-wiki", Target: "https://ones.example.test"}
	cases := []struct {
		name   string
		auth   relayprotocol.Auth
		args   string
		status int
		want   string
	}{
		{"no token", relayprotocol.Auth{Mode: "personal", Username: "u", Secret: "p"}, `{"team":"YM4DjGQY"}`, http.StatusUnauthorized, "personal access token"},
		{"no team", relayprotocol.Auth{Mode: "personal", PAT: "k"}, `{}`, http.StatusBadRequest, "team"},
	}
	for _, test := range cases {
		_, err := runKBSync(context.Background(), nil, r, relayprotocol.Request{
			Kind: relayprotocol.KBSyncKind, Operation: "spaces", Provider: relayprotocol.ProviderOnes,
			Adapter: "ones-wiki", ContentLength: int64(len(test.args)), Auth: test.auth,
		}, test.auth, strings.NewReader(test.args))
		var failure *kbSyncFailure
		if !errors.As(err, &failure) || failure.status != test.status || !strings.Contains(failure.message, test.want) {
			t.Fatalf("%s: err = %v, want kbSyncFailure %d naming %q", test.name, err, test.status, test.want)
		}
	}
}

// The hosted platforms sign in an application, whose id arrives as the
// station credential's username and whose secret as its personal access token.
func TestRunKBSyncSignsInAHostedApplication(t *testing.T) {
	var seenAppID, seenSecret string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/open-apis/auth/v3/tenant_access_token/internal" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		seenAppID, seenSecret = body["app_id"], body["app_secret"]
		io.WriteString(w, `{"code":0,"tenant_access_token":"t-1"}`)
	}))
	defer server.Close()
	r := resource{Kind: "mcp", Adapter: "feishu", Target: server.URL}
	args := `{}`
	res, err := runKBSync(context.Background(), server.Client(), r, relayprotocol.Request{
		Kind: relayprotocol.KBSyncKind, Operation: "teams", Provider: relayprotocol.ProviderFeishu,
		Adapter: "feishu", ContentLength: int64(len(args)),
		Auth: relayprotocol.Auth{Mode: "personal", Username: "cli_abc", PAT: "app-secret"},
	}, relayprotocol.Auth{Mode: "personal", Username: "cli_abc", PAT: "app-secret"}, strings.NewReader(args))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if seenAppID != "cli_abc" || seenSecret != "app-secret" {
		t.Fatalf("app id = %q, secret = %q", seenAppID, seenSecret)
	}
}
