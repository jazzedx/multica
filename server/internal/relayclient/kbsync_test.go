//go:build linux || windows

package relayclient

import (
	"context"
	"encoding/base64"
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
		if r.Header.Get("Authorization") == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/openapi/v2/account/teams":
			io.WriteString(w, `{"teams":[{"uuid":"team-1","name":"研发团队"},{"uuid":"bad id","name":"skip"},{"id":"team-2"}]}`)
		case "/openapi/v2/wiki/spaces":
			if r.URL.Query().Get("teamID") == "" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			io.WriteString(w, `{"spaces":[{"id":"s1","title":"研发","homePageID":"p1"},{"id":"bad id","title":"skip"}]}`)
		case "/openapi/v2/wiki/spaces/s1/pages":
			io.WriteString(w, `{"pages":[{"id":"p1","title":"根","parentID":"s1"},{"id":"p2","title":"子","parentID":"p1"}]}`)
		case "/openapi/v2/wiki/pages/p2":
			io.WriteString(w, `{"id":"p2","title":"子","content":"{\"blocks\":[{\"type\":\"text\",\"text\":[{\"insert\":\"你好\"}]}]}","spaceID":"s1","parentID":"p1"}`)
		case "/rest/api/user/current":
			io.WriteString(w, `{"username":"reader","displayName":"Reader"}`)
		case "/rest/api/space":
			io.WriteString(w, `{"results":[{"key":"RD","name":"R&D"}]}`)
		case "/rest/api/content/search":
			if !strings.Contains(r.URL.Query().Get("cql"), `space = "RD"`) {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			io.WriteString(w, `{"results":[{"id":"10","title":"Guide","version":{"when":"2024-05-01T10:00:00Z"},"ancestors":[{"id":"9"}]}]}`)
		case "/rest/api/content/10":
			io.WriteString(w, `{"id":"10","title":"Guide","version":{"when":"2024-05-01T10:00:00Z"},"body":{"storage":{"value":"<p>Hello</p>"}}}`)
		case "/rest/api/content/10/child/attachment":
			io.WriteString(w, `{"results":[{"id":"20","title":"a.png","metadata":{"mediaType":"image/png"},"extensions":{"fileSize":3}}]}`)
		case "/rest/api/content/20":
			io.WriteString(w, `{"id":"20","title":"a.png"}`)
		case "/rest/api/content/20/download":
			w.Header().Set("Content-Type", "image/png")
			w.Write([]byte("abc"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(server.Close)
	return server, server.Client()
}

func TestOnesKBSyncReadsSpacesTreeAndPage(t *testing.T) {
	server, client := syncFixture(t)
	base := server.URL
	cred := kbSyncCredential{bearer: "ones-key"}

	spaces, err := onesKBSync(context.Background(), client, base, "spaces", kbSyncArgs{Team: "team-1"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	reply := spaces.(kbSyncSpacesReply)
	if len(reply.Spaces) != 1 || reply.Spaces[0].ID != "s1" || reply.Spaces[0].Name != "研发" || reply.Spaces[0].RootID != "p1" {
		t.Fatalf("spaces = %+v", reply.Spaces)
	}

	tree, err := onesKBSync(context.Background(), client, base, "tree", kbSyncArgs{Team: "team-1", SpaceID: "s1"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	if nodes := tree.(kbSyncTreeReply).Nodes; len(nodes) != 2 || nodes[1].ParentID != "p1" || nodes[0].ParentID != "s1" {
		t.Fatalf("tree = %+v", nodes)
	}

	page, err := onesKBSync(context.Background(), client, base, "page", kbSyncArgs{Team: "team-1", PageID: "p2"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	body := page.(kbSyncPage)
	if body.Format != "blocks" || !strings.Contains(body.Body, "你好") || body.Title != "子" {
		t.Fatalf("page = %+v", body)
	}
}

func TestOnesKBSyncListsTheTokensTeams(t *testing.T) {
	server, client := syncFixture(t)
	reply, err := onesKBSync(context.Background(), client, server.URL, "teams", kbSyncArgs{}, kbSyncCredential{bearer: "ones-key"})
	if err != nil {
		t.Fatal(err)
	}
	teams := reply.(kbSyncTeamsReply).Teams
	if len(teams) != 2 || teams[0].ID != "team-1" || teams[0].Name != "研发团队" || teams[1].ID != "team-2" || teams[1].Name != "team-2" {
		t.Fatalf("teams = %+v", teams)
	}
	if _, err := onesKBSync(context.Background(), client, server.URL, "teams", kbSyncArgs{}, kbSyncCredential{username: "u", secret: "p"}); err == nil {
		t.Fatal("listing teams needs the token")
	}
}

func TestConfluenceKBSyncHasNoTeams(t *testing.T) {
	server, client := syncFixture(t)
	reply, err := confluenceKBSync(context.Background(), client, server.URL, "teams", kbSyncArgs{}, kbSyncCredential{username: "reader", secret: "fixture"})
	if err != nil {
		t.Fatal(err)
	}
	if teams := reply.(kbSyncTeamsReply).Teams; len(teams) != 0 {
		t.Fatalf("teams = %+v", teams)
	}
}

func TestOnesKBSyncNeedsTokenAndTeam(t *testing.T) {
	server, client := syncFixture(t)
	if _, err := onesKBSync(context.Background(), client, server.URL, "spaces", kbSyncArgs{Team: "team-1"}, kbSyncCredential{username: "u", secret: "p"}); err == nil {
		t.Fatal("a domain account must not reach the ONES OpenAPI")
	}
	if _, err := onesKBSync(context.Background(), client, server.URL, "spaces", kbSyncArgs{}, kbSyncCredential{bearer: "k"}); err == nil {
		t.Fatal("a team is required")
	}
}

func TestConfluenceKBSyncReadsSpacesTreePageAndAsset(t *testing.T) {
	server, client := syncFixture(t)
	base := server.URL
	cred := kbSyncCredential{username: "reader", secret: "fixture"}

	spaces, err := confluenceKBSync(context.Background(), client, base, "spaces", kbSyncArgs{}, cred)
	if err != nil {
		t.Fatal(err)
	}
	if reply := spaces.(kbSyncSpacesReply); len(reply.Spaces) != 1 || reply.Spaces[0].ID != "RD" || reply.Spaces[0].Name != "R&D" || reply.Account != "reader" {
		t.Fatalf("spaces = %+v", spaces)
	}

	tree, err := confluenceKBSync(context.Background(), client, base, "tree", kbSyncArgs{SpaceID: "RD"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	nodes := tree.(kbSyncTreeReply).Nodes
	if len(nodes) != 1 || nodes[0].ID != "10" || nodes[0].ParentID != "9" || nodes[0].UpdatedAt != "2024-05-01T10:00:00Z" {
		t.Fatalf("tree = %+v", nodes)
	}

	page, err := confluenceKBSync(context.Background(), client, base, "page", kbSyncArgs{PageID: "10"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	body := page.(kbSyncPage)
	if body.Format != "storage" || body.Body != "<p>Hello</p>" || len(body.Attachments) != 1 || body.Attachments[0].Filename != "a.png" || body.Attachments[0].SizeBytes != 3 {
		t.Fatalf("page = %+v", body)
	}

	asset, err := confluenceKBSync(context.Background(), client, base, "asset", kbSyncArgs{AssetID: "20"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	downloaded := asset.(kbSyncAsset)
	data, err := base64.StdEncoding.DecodeString(downloaded.ContentBase64)
	if err != nil || string(data) != "abc" || downloaded.Filename != "a.png" || downloaded.ContentType != "image/png" {
		t.Fatalf("asset = %+v (%v)", downloaded, err)
	}
}

func TestRunKBSyncAuthenticatesWithTheSourceCredential(t *testing.T) {
	var seen string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.Header.Get("Authorization")
		if r.URL.Path == "/rest/api/user/current" {
			io.WriteString(w, `{"username":"reader"}`)
			return
		}
		io.WriteString(w, `{"spaces":[]}`)
	}))
	defer server.Close()
	r := resource{ID: "01a2741d-2b89-7517-bb29-5804ac1be66c", Kind: "mcp", Adapter: "confluence", Target: server.URL}
	args := strings.NewReader(`{}`)
	res, err := runKBSync(context.Background(), server.Client(), r, relayprotocol.Request{
		Kind: relayprotocol.KBSyncKind, Operation: "spaces", Provider: relayprotocol.ProviderConflue,
		Adapter: "confluence", ContentLength: 2, Auth: relayprotocol.Auth{Mode: "personal", PAT: "pat-value"},
	}, relayprotocol.Auth{Mode: "personal", PAT: "pat-value"}, args)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if seen != "Bearer pat-value" {
		t.Fatalf("authorization = %q", seen)
	}
	body, _ := io.ReadAll(res.Body)
	var reply map[string]any
	if json.Unmarshal(body, &reply) != nil || reply["account"] != "reader" {
		t.Fatalf("reply = %s", body)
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

// ONES wraps every OpenAPI reply; reading the raw envelope made a real
// response look like an empty space list.
func TestOnesKBSyncUnwrapsTheSuccessEnvelope(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-REQUEST-CSRF-TOKEN") == "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		io.WriteString(w, `{"result":"SUCCESS","data":{"spaces":[{"id":"RspKmMRA","title":"Vertex AI","homePageID":"Vapajpsy"}]}}`)
	}))
	t.Cleanup(server.Close)
	reply, err := onesKBSync(context.Background(), server.Client(), server.URL, "spaces", kbSyncArgs{Team: "YM4DjGQY"}, kbSyncCredential{bearer: "ones-key"})
	if err != nil {
		t.Fatal(err)
	}
	spaces := reply.(kbSyncSpacesReply).Spaces
	if len(spaces) != 1 || spaces[0].ID != "RspKmMRA" || spaces[0].Name != "Vertex AI" || spaces[0].RootID != "Vapajpsy" {
		t.Fatalf("spaces = %+v", spaces)
	}
}

func TestOnesKBSyncReportsARefusedRead(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"result":"FAIL","data":{"message":"token has no wiki scope"}}`)
	}))
	t.Cleanup(server.Close)
	_, err := onesKBSync(context.Background(), server.Client(), server.URL, "teams", kbSyncArgs{}, kbSyncCredential{bearer: "ones-key"})
	if err == nil || !strings.Contains(err.Error(), "token has no wiki scope") {
		t.Fatalf("err = %v", err)
	}
}

// A read that fails transiently must be retried, not reported as a sync
// failure: ONES and the gateway in front of it answer a heavy read with a 5xx
// or a 429 often enough that one attempt is not evidence the site is down.
func TestKBSyncGetRetriesTransientUpstreamFailures(t *testing.T) {
	var attempts []int
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts = append(attempts, len(attempts)+1)
		if len(attempts) < 3 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		io.WriteString(w, `{"result":"SUCCESS","data":{"spaces":[]}}`)
	}))
	defer server.Close()
	data, err := kbSyncGet(context.Background(), server.Client(), server.URL, "/openapi/v2/wiki/spaces", kbSyncCredential{bearer: "k"})
	if err != nil {
		t.Fatalf("a transient 502 ended the read: %v", err)
	}
	if len(attempts) != 3 {
		t.Fatalf("attempts = %d, want 3", len(attempts))
	}
	if _, ok := data["spaces"]; !ok {
		t.Fatalf("reply = %+v", data)
	}
}

func TestKBSyncGetReportsTheUpstreamStatus(t *testing.T) {
	cases := []struct {
		status int
		want   int
	}{
		{http.StatusTooManyRequests, http.StatusTooManyRequests},
		{http.StatusInternalServerError, http.StatusInternalServerError},
		{http.StatusGatewayTimeout, http.StatusGatewayTimeout},
		{http.StatusNotFound, http.StatusBadGateway},
		{http.StatusBadRequest, http.StatusBadGateway},
	}
	for _, test := range cases {
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(test.status)
		}))
		_, err := kbSyncGetOnce(context.Background(), server.Client(), server.URL, "/openapi/v2/wiki/spaces", kbSyncCredential{bearer: "k"})
		server.Close()
		var upstream *relayUpstreamStatus
		if !errors.As(err, &upstream) || upstream.status != test.want {
			t.Fatalf("upstream %d: err = %v, want relayUpstreamStatus %d", test.status, err, test.want)
		}
	}
}

func TestKBSyncGetDoesNotRetryARejectedCredential(t *testing.T) {
	calls := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	if _, err := kbSyncGet(context.Background(), server.Client(), server.URL, "/openapi/v2/wiki/spaces", kbSyncCredential{bearer: "k"}); !errors.Is(err, errUnauthorized) {
		t.Fatalf("err = %v, want errUnauthorized", err)
	}
	if calls != 1 {
		t.Fatalf("calls = %d, want 1", calls)
	}
}
