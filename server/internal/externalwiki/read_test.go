package externalwiki

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// onesFixture answers the ONES OpenAPI reads the way the site does: every reply
// wrapped in a result envelope.
func onesFixture(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer ones-key" || r.Header.Get("X-REQUEST-CSRF-TOKEN") == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/openapi/v2/account/teams":
			io.WriteString(w, `{"result":"SUCCESS","data":{"teams":[{"uuid":"team-1","name":"研发团队"},{"uuid":"bad id","name":"skip"}]}}`)
		case "/openapi/v2/wiki/spaces":
			if r.URL.Query().Get("teamID") != "team-1" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			io.WriteString(w, `{"result":"SUCCESS","data":{"spaces":[{"id":"s1","title":"研发","homePageID":"p1"}]}}`)
		case "/openapi/v2/wiki/spaces/s1/pages":
			io.WriteString(w, `{"result":"SUCCESS","data":{"pages":[{"id":"p1","title":"根","parentID":"s1"},{"id":"p2","title":"子","parentID":"p1"}]}}`)
		case "/openapi/v2/wiki/pages/p2":
			io.WriteString(w, `{"result":"SUCCESS","data":{"title":"子","content":"{\"blocks\":[{\"type\":\"text\",\"text\":[{\"insert\":\"你好\"}]}]}"}}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func TestOnesReadsSpacesTreeAndPage(t *testing.T) {
	server := onesFixture(t)
	cred := Credential{PAT: "ones-key"}

	spaces, err := Read(server.Client(), ProviderOnes, server.URL, "spaces", Args{Team: "team-1"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	listed := spaces.(SpacesReply).Spaces
	if len(listed) != 1 || listed[0].ID != "s1" || listed[0].Name != "研发" || listed[0].RootID != "p1" {
		t.Fatalf("spaces = %+v", listed)
	}

	tree, err := Read(server.Client(), ProviderOnes, server.URL, "tree", Args{Team: "team-1", SpaceID: "s1"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	nodes := tree.(TreeReply).Nodes
	if len(nodes) != 2 || nodes[1].ParentID != "p1" || nodes[0].ParentID != "s1" {
		t.Fatalf("nodes = %+v", nodes)
	}

	page, err := Read(server.Client(), ProviderOnes, server.URL, "page", Args{Team: "team-1", PageID: "p2"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	body := page.(PagePayload)
	if body.Format != "blocks" || !strings.Contains(body.Body, "你好") || body.Title != "子" {
		t.Fatalf("page = %+v", body)
	}
}

func TestOnesRequiresTokenAndTeam(t *testing.T) {
	server := onesFixture(t)
	if _, err := Read(server.Client(), ProviderOnes, server.URL, "spaces", Args{Team: "team-1"}, Credential{Username: "u", Secret: "p"}); err == nil {
		t.Fatal("a domain account must not reach the ONES OpenAPI")
	}
	if _, err := Read(server.Client(), ProviderOnes, server.URL, "spaces", Args{}, Credential{PAT: "ones-key"}); err == nil {
		t.Fatal("a team is required")
	}
}

func TestOnesReportsAFailEnvelope(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"result":"FAIL","data":{"message":"token has no wiki scope"}}`)
	}))
	defer server.Close()
	_, err := Read(server.Client(), ProviderOnes, server.URL, "teams", Args{}, Credential{PAT: "k"})
	if err == nil || !strings.Contains(err.Error(), "token has no wiki scope") {
		t.Fatalf("err = %v", err)
	}
}

func confluenceFixture(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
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
	return server
}

func TestConfluenceReadsSpacesTreePageAndAsset(t *testing.T) {
	server := confluenceFixture(t)
	cred := Credential{Username: "reader", Secret: "fixture"}

	spaces, err := Read(server.Client(), ProviderConfluence, server.URL, "spaces", Args{}, cred)
	if err != nil {
		t.Fatal(err)
	}
	reply := spaces.(SpacesReply)
	if len(reply.Spaces) != 1 || reply.Spaces[0].ID != "RD" || reply.Account != "reader" {
		t.Fatalf("spaces = %+v", reply)
	}

	tree, err := Read(server.Client(), ProviderConfluence, server.URL, "tree", Args{SpaceID: "RD"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	nodes := tree.(TreeReply).Nodes
	if len(nodes) != 1 || nodes[0].ID != "10" || nodes[0].ParentID != "9" || nodes[0].UpdatedAt != "2024-05-01T10:00:00Z" {
		t.Fatalf("nodes = %+v", nodes)
	}

	page, err := Read(server.Client(), ProviderConfluence, server.URL, "page", Args{PageID: "10"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	body := page.(PagePayload)
	if body.Format != "storage" || body.Body != "<p>Hello</p>" || len(body.Attachments) != 1 || body.Attachments[0].Filename != "a.png" {
		t.Fatalf("page = %+v", body)
	}

	asset, err := Read(server.Client(), ProviderConfluence, server.URL, "asset", Args{AssetID: "20"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	downloaded := asset.(Asset)
	data, err := base64.StdEncoding.DecodeString(downloaded.ContentBase64)
	if err != nil || string(data) != "abc" || downloaded.ContentType != "image/png" {
		t.Fatalf("asset = %+v (%v)", downloaded, err)
	}
}

// feishuFixture answers the wiki, docx and media endpoints of a Feishu wiki:
// one space with a root node and one child docx page.
func feishuFixture(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/open-apis/auth/v3/tenant_access_token/internal" {
			var body map[string]string
			_ = decodeJSON(r, &body)
			if body["app_id"] != "cli_abc" || body["app_secret"] != "app-secret" {
				io.WriteString(w, `{"code":10003,"msg":"invalid app"}`)
				return
			}
			io.WriteString(w, `{"code":0,"tenant_access_token":"t-1"}`)
			return
		}
		if r.Header.Get("Authorization") != "Bearer t-1" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/open-apis/wiki/v2/spaces":
			io.WriteString(w, `{"code":0,"data":{"items":[{"space_id":"space-1","name":"产品知识库"}],"has_more":false}}`)
		case "/open-apis/wiki/v2/spaces/space-1/nodes":
			if r.URL.Query().Get("parent_node_token") == "" {
				io.WriteString(w, `{"code":0,"data":{"items":[{"node_token":"n1","title":"根节点","has_child":true}],"has_more":false}}`)
				return
			}
			io.WriteString(w, `{"code":0,"data":{"items":[{"node_token":"n2","parent_node_token":"n1","title":"子文档","obj_type":"docx"}],"has_more":false}}`)
		case "/open-apis/wiki/v2/spaces/get_node":
			if r.URL.Query().Get("token") != "n2" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			io.WriteString(w, `{"code":0,"data":{"node":{"obj_token":"doxcn1","obj_type":"docx","title":"子文档"}}}`)
		case "/open-apis/docx/v1/documents/doxcn1/blocks":
			io.WriteString(w, `{"code":0,"data":{"items":[
{"block_id":"doxcn1","block_type":1,"children":["b1","b2","b3"]},
{"block_id":"b1","block_type":3,"heading1":{"elements":[{"text_run":{"content":"第一节","text_element_style":{}}}]}},
{"block_id":"b2","block_type":2,"text":{"elements":[{"text_run":{"content":"加粗","text_element_style":{"bold":true}}},{"text_run":{"content":" 正文","text_element_style":{}}}]}},
{"block_id":"b3","block_type":27,"image":{"token":"boxcn-image"}}
],"has_more":false}}`)
		case "/open-apis/drive/v1/medias/boxcn-image/download":
			w.Header().Set("Content-Type", "image/png")
			w.Write([]byte("png"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func TestFeishuReadsWikiTreeAndConvertsTheDocument(t *testing.T) {
	server := feishuFixture(t)
	cred := Credential{AppID: "cli_abc", PAT: "app-secret"}

	spaces, err := Read(server.Client(), ProviderFeishu, server.URL, "spaces", Args{}, cred)
	if err != nil {
		t.Fatal(err)
	}
	listed := spaces.(SpacesReply).Spaces
	if len(listed) != 1 || listed[0].ID != "space-1" || listed[0].Name != "产品知识库" {
		t.Fatalf("spaces = %+v", listed)
	}

	tree, err := Read(server.Client(), ProviderFeishu, server.URL, "tree", Args{SpaceID: "space-1"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	nodes := tree.(TreeReply).Nodes
	if len(nodes) != 2 || nodes[1].ParentID != "n1" || nodes[1].Title != "子文档" {
		t.Fatalf("nodes = %+v", nodes)
	}

	page, err := Read(server.Client(), ProviderFeishu, server.URL, "page", Args{PageID: "n2"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	body := page.(PagePayload)
	for _, want := range []string{"# 第一节", "**加粗**", AssetPlaceholderPrefix + "image:boxcn-image"} {
		if !strings.Contains(body.Body, want) {
			t.Fatalf("body = %q, want it to contain %q", body.Body, want)
		}
	}
	if len(body.Attachments) != 1 || body.Attachments[0].ID != "boxcn-image" {
		t.Fatalf("attachments = %+v", body.Attachments)
	}

	asset, err := Read(server.Client(), ProviderFeishu, server.URL, "asset", Args{AssetID: "boxcn-image"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	data, err := base64.StdEncoding.DecodeString(asset.(Asset).ContentBase64)
	if err != nil || string(data) != "png" {
		t.Fatalf("asset = %+v (%v)", asset, err)
	}
}

func TestFeishuRefusesARefusedApplicationCredential(t *testing.T) {
	server := feishuFixture(t)
	_, err := Read(server.Client(), ProviderFeishu, server.URL, "spaces", Args{}, Credential{AppID: "cli_abc", PAT: "wrong"})
	var failure *Failure
	if !errors.As(err, &failure) || failure.Status != http.StatusUnauthorized {
		t.Fatalf("err = %v, want a refusal naming the application", err)
	}
}

func TestDingtalkReadsKnowledgeBasesTreeAndDocuments(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1.0/oauth2/accessToken" {
			var body map[string]string
			_ = decodeJSON(r, &body)
			if body["appKey"] != "dingkey" || body["appSecret"] != "ding-secret" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			io.WriteString(w, `{"accessToken":"dt-1","expireIn":7200}`)
			return
		}
		if r.Header.Get("x-acs-dingtalk-access-token") != "dt-1" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/v1.0/doc/workspaces":
			io.WriteString(w, `{"workspaces":[{"workspaceId":"w1","name":"研发知识库"}]}`)
		case "/v1.0/doc/workspaces/w1/nodes":
			if r.URL.Query().Get("parentNodeId") == "" {
				io.WriteString(w, `{"nodes":[{"nodeId":"f1","name":"目录","type":"folder"},{"nodeId":"d1","name":"文档","type":"document"}]}`)
				return
			}
			io.WriteString(w, `{"nodes":[{"nodeId":"d2","name":"子文档","type":"document","parentNodeId":"f1"}]}`)
		case "/v1.0/doc/sections/d1":
			io.WriteString(w, `{"title":"文档","content":{"markdown":"# 标题\n正文"},"updatedAt":"2024-05-01T10:00:00Z"}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	cred := Credential{AppID: "dingkey", PAT: "ding-secret"}

	spaces, err := Read(server.Client(), ProviderDingtalk, server.URL, "spaces", Args{}, cred)
	if err != nil {
		t.Fatal(err)
	}
	if listed := spaces.(SpacesReply).Spaces; len(listed) != 1 || listed[0].ID != "w1" {
		t.Fatalf("spaces = %+v", listed)
	}

	tree, err := Read(server.Client(), ProviderDingtalk, server.URL, "tree", Args{SpaceID: "w1"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	nodes := tree.(TreeReply).Nodes
	if len(nodes) != 3 || nodes[2].ParentID != "f1" {
		t.Fatalf("nodes = %+v", nodes)
	}

	page, err := Read(server.Client(), ProviderDingtalk, server.URL, "page", Args{PageID: "d1"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	body := page.(PagePayload)
	if body.Title != "文档" || !strings.Contains(body.Body, "正文") {
		t.Fatalf("page = %+v", body)
	}
}

// A read that fails transiently must be retried: the wiki sites answer a heavy
// read with a 5xx often enough that one attempt is not evidence the site is
// down.
func TestReadRetriesTransientFailures(t *testing.T) {
	attempts := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts++
		if attempts < 3 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		io.WriteString(w, `{"spaces":[]}`)
	}))
	defer server.Close()
	if _, err := Read(server.Client(), ProviderOnes, server.URL, "teams", Args{}, Credential{PAT: "k"}); err != nil {
		t.Fatalf("a transient 502 ended the read: %v", err)
	}
	if attempts != 3 {
		t.Fatalf("attempts = %d, want 3", attempts)
	}
}

// A rejected credential is not retried: the same token cannot start working.
func TestReadDoesNotRetryARejectedCredential(t *testing.T) {
	calls := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	_, err := Read(server.Client(), ProviderConfluence, server.URL, "spaces", Args{}, Credential{Username: "u", Secret: "p"})
	if !errors.Is(err, ErrCredentialRejected) {
		t.Fatalf("err = %v, want ErrCredentialRejected", err)
	}
	if calls != 1 {
		t.Fatalf("calls = %d, want 1", calls)
	}
}

func TestNormalizeSite(t *testing.T) {
	cases := []struct {
		name     string
		provider Provider
		raw      string
		want     string
		wantErr  bool
	}{
		{"default ones site", ProviderOnes, "", "https://ones.poissonsoft.com", false},
		{"custom ones endpoint", ProviderOnes, "https://ones.poissonsoft.com/", "https://ones.poissonsoft.com", false},
		{"internal confluence", ProviderConfluence, "http://wiki.internal:8090", "http://wiki.internal:8090", false},
		{"default feishu api host", ProviderFeishu, "", "https://open.feishu.cn", false},
		{"query is refused", ProviderOnes, "https://ones.example.test/?a=1", "", true},
		{"embedded credential is refused", ProviderOnes, "https://user:pw@ones.example.test", "", true},
		{"not a URL", ProviderOnes, "ones.poissonsoft.com", "", true},
	}
	for _, test := range cases {
		got, err := NormalizeSite(test.provider, test.raw)
		if test.wantErr {
			if err == nil {
				t.Fatalf("%s: got %q, want an error", test.name, got)
			}
			continue
		}
		if err != nil || got != test.want {
			t.Fatalf("%s: got %q (%v), want %q", test.name, got, err, test.want)
		}
	}
}

func TestReadRejectsUnsupportedProviders(t *testing.T) {
	if _, err := Read(http.DefaultClient, Provider("gitlab"), "", "teams", Args{}, Credential{}); err == nil {
		t.Fatal("an unknown provider must be refused")
	}
	if _, err := Read(http.DefaultClient, ProviderOnes, "https://ones.example.test", "delete", Args{}, Credential{PAT: "k"}); err == nil {
		t.Fatal("an unknown read must be refused")
	}
}

// decodeJSON reads one JSON body without failing the test: a fixture whose
// body does not parse is answered by the handler's own status code.
func decodeJSON(r *http.Request, target any) error {
	data, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		return err
	}
	return json.Unmarshal(data, target)
}

// A Feishu application added to one cloud document (rather than to a wiki
// space) syncs that document: its tree is the single document node and its
// body is the docx block content.
func TestFeishuSyncsACloudDocumentTheAppWasAddedTo(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/open-apis/auth/v3/tenant_access_token/internal" {
			io.WriteString(w, `{"code":0,"tenant_access_token":"t-1","expire":7200}`)
			return
		}
		if r.Header.Get("Authorization") != "Bearer t-1" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/open-apis/docx/v1/documents/doxcnDoc":
			io.WriteString(w, `{"code":0,"data":{"document":{"document_id":"doxcnDoc","title":"产品方案"}}}`)
		case "/open-apis/docx/v1/documents/doxcnDoc/blocks":
			io.WriteString(w, `{"code":0,"data":{"items":[
{"block_id":"doxcnDoc","block_type":1,"children":["b1"]},
{"block_id":"b1","block_type":2,"text":{"elements":[{"text_run":{"content":"正文内容","text_element_style":{}}}]}}
],"has_more":false}}`)
		case "/open-apis/wiki/v2/spaces/get_node":
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	cred := Credential{AppID: "cli_abc", PAT: "app-secret"}

	tree, err := Read(server.Client(), ProviderFeishu, server.URL, "tree", Args{RootID: "doxcnDoc"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	nodes := tree.(TreeReply).Nodes
	if len(nodes) != 1 || nodes[0].ID != "doxcnDoc" || nodes[0].Title != "产品方案" {
		t.Fatalf("nodes = %+v", nodes)
	}

	page, err := Read(server.Client(), ProviderFeishu, server.URL, "page", Args{PageID: "doxcnDoc"}, cred)
	if err != nil {
		t.Fatal(err)
	}
	body := page.(PagePayload)
	if body.Title != "产品方案" || !strings.Contains(body.Body, "正文内容") {
		t.Fatalf("page = %+v", body)
	}
}

// An application that lacks a scope is not a wrong credential: the platform's
// message names the scope, and that is what the member must see.
func TestPermissionDenialKeepsThePlatformMessage(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1.0/oauth2/accessToken" {
			io.WriteString(w, `{"accessToken":"dt-1","expireIn":7200}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		io.WriteString(w, `{"code":"Forbidden.AccessDenied.AccessTokenPermissionDenied","message":"应用尚未开通所需的权限：[Document.Workspace.Read]","requiredScopes":["Document.Workspace.Read"]}`)
	}))
	defer server.Close()
	_, err := Read(server.Client(), ProviderDingtalk, server.URL, "spaces", Args{}, Credential{AppID: "dingkey", PAT: "ding-secret"})
	var denied *PermissionDenied
	if !errors.As(err, &denied) {
		t.Fatalf("err = %v, want a permission denial", err)
	}
	if !strings.Contains(denied.Message, "Document.Workspace.Read") {
		t.Fatalf("message = %q, want the missing scope", denied.Message)
	}
	if errors.Is(err, ErrCredentialRejected) {
		t.Fatal("a missing scope must not read as a rejected credential")
	}
}
