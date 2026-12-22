package openconnector

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	sdk "github.com/multica-ai/multica/server/pkg/composio"
)

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/providers", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer runtime" {
			http.Error(w, `{"success":false,"message":"unauthorized"}`, http.StatusUnauthorized)
			return
		}
		services := r.URL.Query()["service"]
		all := map[string]map[string]any{
			"ones":         {"service": "ones", "displayName": "Ones", "authTypes": []string{"custom_credential"}, "categories": []map[string]string{{"id": "Developer Tools", "displayName": "Developer Tools"}}},
			"confluence":   {"service": "confluence", "displayName": "Confluence", "authTypes": []string{"oauth2", "api_key"}, "categories": []map[string]string{{"id": "Productivity", "displayName": "Productivity"}}},
			"jira":         {"service": "jira", "displayName": "Jira", "authTypes": []string{"oauth2", "custom_credential"}},
			"dingtalk_mcp": {"service": "dingtalk_mcp", "displayName": "DingTalk MCP", "authTypes": []string{"custom_credential"}},
			"feishu":       {"service": "feishu", "displayName": "Feishu", "authTypes": []string{"oauth2"}},
			"github":       {"service": "github", "displayName": "GitHub", "authTypes": []string{"api_key"}, "categories": []map[string]string{{"id": "Developer Tools", "displayName": "Developer Tools"}}},
		}
		out := []map[string]any{}
		if len(services) == 0 {
			// No service filter: the runtime returns every provider it supports.
			for _, p := range all {
				out = append(out, p)
			}
		} else {
			for _, s := range services {
				if p, ok := all[s]; ok {
					out = append(out, p)
				}
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": out})
	})
	mux.HandleFunc("/v1/actions", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("service") != "jira" {
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": []any{}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": []map[string]any{
			{"id": "jira.add_comment", "service": "jira", "name": "add_comment", "description": "Add comment", "operationType": "write", "inputSchema": map[string]any{"type": "object"}},
			{"id": "jira.search_issues", "service": "jira", "name": "search_issues", "description": "Search", "operationType": "read", "inputSchema": map[string]any{"type": "object"}},
		}})
	})
	mux.HandleFunc("/v1/actions/", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-oo-connector-app-id") != "conn-1" {
			http.Error(w, `{"success":false,"message":"connection_not_allowed"}`, http.StatusForbidden)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["input"].(map[string]any)["issueIdOrKey"] != "ABC-1" {
			http.Error(w, `{"success":false,"message":"bad input"}`, http.StatusBadRequest)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": map[string]any{"id": "1"}})
	})
	connections := func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer admin" {
			http.Error(w, `{"error":{"message":"unauthorized"}}`, http.StatusUnauthorized)
			return
		}
		if r.Method == http.MethodPut {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["connectionName"] != "mu-user-1" || body["authType"] != "custom_credential" {
				http.Error(w, `{"error":{"message":"bad body"}}`, http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "conn-new", "service": "jira", "connectionName": "mu-user-1", "configured": true})
			return
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"id": "conn-1", "service": "jira", "connectionName": "mu-user-1", "authType": "custom_credential", "configured": true},
			{"id": "virtual", "service": "jira", "connectionName": "default", "authType": "no_auth", "configured": true, "virtual": true},
			{"id": "other", "service": "github", "connectionName": "mu-user-1", "configured": true},
		})
	}
	mux.HandleFunc("/api/connections", connections)
	mux.HandleFunc("/api/connections/", connections)
	mux.HandleFunc("/v1/providers/jira/setup", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer admin" {
			http.Error(w, `{"success":false,"message":"unauthorized"}`, http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": map[string]any{
			"service": "jira",
			"auth": []map[string]any{
				{"type": "oauth2"},
				{"type": "custom_credential", "fields": []map[string]any{
					{"key": "baseUrl", "label": "Instance URL", "required": true},
					{"key": "personalAccessToken", "label": "Personal access token", "secret": true, "required": true},
				}},
			},
		}})
	})
	return httptest.NewServer(mux)
}

func newTestClient(t *testing.T, url string) *Client {
	t.Helper()
	c, err := NewClient(Options{
		BaseURL:       url,
		AdminToken:    "admin",
		RuntimeToken:  "runtime",
		StateSecret:   []byte("secret"),
		PublicBaseURL: "https://multica.example",
		Now:           func() time.Time { return time.Unix(1700000000, 0) },
	})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestListToolkitsExposesMappedAppsInOrder(t *testing.T) {
	srv := newTestServer(t)
	defer srv.Close()
	c := newTestClient(t, srv.URL)
	resp, err := c.ListToolkits(context.Background(), sdk.ListToolkitsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	var slugs []string
	for _, tk := range resp.Items {
		slugs = append(slugs, tk.Slug)
	}
	want := "ones,confluence,jira,dingtalk,feishu,github"
	if strings.Join(slugs, ",") != want {
		t.Fatalf("slugs = %v, want %s", slugs, want)
	}
	if resp.Items[0].Name != "Ones" || resp.Items[3].Name != "DingTalk" || resp.Items[5].Name != "GitHub" {
		t.Fatalf("unexpected names: %+v", resp.Items)
	}
	// Providers beyond the pinned common apps are exposed and resolvable by slug.
	tk, err := c.GetToolkit(context.Background(), "github")
	if err != nil || tk.Slug != "github" || tk.Name != "GitHub" {
		t.Fatalf("GetToolkit(github) = %+v, %v", tk, err)
	}
	// A provider the runtime does not report stays unknown.
	if _, err := c.GetToolkit(context.Background(), "not_a_provider"); err == nil {
		t.Fatal("unknown toolkit resolved")
	}
}

func TestListAuthConfigsMarksKeyProviders(t *testing.T) {
	srv := newTestServer(t)
	defer srv.Close()
	c := newTestClient(t, srv.URL)
	resp, err := c.ListAuthConfigs(context.Background(), sdk.ListAuthConfigsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	schemes := map[string]string{}
	for _, ac := range resp.Items {
		schemes[ac.Toolkit.Slug] = ac.AuthScheme
		if ac.ID != "oc:"+ac.Toolkit.Slug || ac.Status != "ENABLED" {
			t.Fatalf("unexpected auth config: %+v", ac)
		}
	}
	if schemes["jira"] != "API_KEY" || schemes["ones"] != "API_KEY" || schemes["dingtalk"] != "API_KEY" || schemes["confluence"] != "API_KEY" {
		t.Fatalf("schemes = %v", schemes)
	}
}

func TestConnectTokenRoundTripAndTamper(t *testing.T) {
	srv := newTestServer(t)
	defer srv.Close()
	c := newTestClient(t, srv.URL)
	link, err := c.CreateLink(context.Background(), sdk.CreateLinkRequest{
		AuthConfigID: "oc:jira",
		UserID:       "user-1",
		CallbackURL:  "https://multica.example/api/integrations/composio/callback?state=abc",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(link.RedirectURL, "https://multica.example"+ConnectFormPath+"?t=") {
		t.Fatalf("redirect = %q", link.RedirectURL)
	}
	token := strings.TrimPrefix(link.RedirectURL, "https://multica.example"+ConnectFormPath+"?t=")
	claims, err := c.VerifyConnectToken(token)
	if err != nil {
		t.Fatal(err)
	}
	if claims.Slug != "jira" || claims.OwnerID != "user-1" {
		t.Fatalf("claims = %+v", claims)
	}
	if _, err := c.VerifyConnectToken(token + "x"); err == nil {
		t.Fatal("tampered token accepted")
	}
	expired := newTestClient(t, srv.URL)
	expired.now = func() time.Time { return time.Unix(1700000000+3600, 0) }
	if _, err := expired.VerifyConnectToken(token); err == nil {
		t.Fatal("expired token accepted")
	}
}

func TestListConnectedAccountsMapsOwnersAndFilters(t *testing.T) {
	srv := newTestServer(t)
	defer srv.Close()
	c := newTestClient(t, srv.URL)
	resp, err := c.ListConnectedAccounts(context.Background(), sdk.ListConnectedAccountsRequest{ConnectedAccountIDs: []string{"conn-1"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(resp.Items) != 1 {
		t.Fatalf("items = %+v", resp.Items)
	}
	acct := resp.Items[0]
	if acct.UserID != "user-1" || acct.AuthConfig.ID != "oc:jira" || acct.Toolkit.Slug != "jira" || acct.Status != "ACTIVE" {
		t.Fatalf("account = %+v", acct)
	}
	// Virtual and unknown-service connections are never surfaced; a provider
	// outside the pinned common apps (github) is mapped like any other.
	all, err := c.ListConnectedAccounts(context.Background(), sdk.ListConnectedAccountsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if len(all.Items) != 2 {
		t.Fatalf("all items = %+v", all.Items)
	}
	if all.Items[1].Toolkit.Slug != "github" || all.Items[1].AuthConfig.ID != "oc:github" {
		t.Fatalf("dynamic account = %+v", all.Items[1])
	}
}

func TestToolsAndExecutePinConnection(t *testing.T) {
	srv := newTestServer(t)
	defer srv.Close()
	c := newTestClient(t, srv.URL)
	tools, err := c.ListTools(context.Background(), sdk.ListToolsRequest{ToolkitSlug: "jira"})
	if err != nil {
		t.Fatal(err)
	}
	if len(tools.Items) != 2 || tools.Items[1].Slug != "JIRA_SEARCH_ISSUES" {
		t.Fatalf("tools = %+v", tools.Items)
	}
	resp, err := c.ExecuteTool(context.Background(), "JIRA_ADD_COMMENT", sdk.ExecuteToolRequest{
		Arguments:          map[string]any{"issueIdOrKey": "ABC-1"},
		ConnectedAccountID: "conn-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !resp.Successful || resp.Data["id"] != "1" {
		t.Fatalf("response = %+v", resp)
	}
	// A different connection id is refused and reported as an unsuccessful call.
	resp, err = c.ExecuteTool(context.Background(), "JIRA_ADD_COMMENT", sdk.ExecuteToolRequest{
		Arguments:          map[string]any{"issueIdOrKey": "ABC-1"},
		ConnectedAccountID: "conn-other",
	})
	if err != nil {
		t.Fatal(err)
	}
	if resp.Successful {
		t.Fatalf("expected failure, got %+v", resp)
	}
}

func TestCredentialFormAndCreateConnection(t *testing.T) {
	srv := newTestServer(t)
	defer srv.Close()
	c := newTestClient(t, srv.URL)
	authType, fields, ok, err := c.CredentialForm(context.Background(), "jira")
	if err != nil || !ok || authType != "custom_credential" || len(fields) != 2 {
		t.Fatalf("form = %q %v %v %v", authType, fields, ok, err)
	}
	id, err := c.CreateConnection(context.Background(), "jira", "user-1", "custom_credential", map[string]string{
		"baseUrl": "https://jira.example.com", "personalAccessToken": "pat",
	})
	if err != nil || id != "conn-new" {
		t.Fatalf("id = %q err = %v", id, err)
	}
}
