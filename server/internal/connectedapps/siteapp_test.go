package connectedapps

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
)

func TestSiteAppPersonalLogin(t *testing.T) {
	domain := strings.TrimPrefix(SiteAppDefaultSite(SiteAppConfluence), "https://wiki.")
	address := "Alice.Smith@" + domain
	for _, slug := range []string{SiteAppConfluence, SiteAppOnes, SiteAppSonarQube, SiteAppDevOps} {
		if got := SiteAppPersonalLogin(slug, address); got != "Alice.Smith" {
			t.Errorf("%s login = %q", slug, got)
		}
		for _, user := range []string{
			"alice", "alice@example.org", address + ".example.org", "alice@sub." + domain,
			"alice@@" + domain, "@" + domain, "alice @" + domain, "domain\\alice@" + domain,
		} {
			if got := SiteAppPersonalLogin(slug, user); got != user {
				t.Errorf("unexpected %s login rewrite for %q", slug, user)
			}
		}
	}
	for _, slug := range []string{SiteAppRBT, SiteAppNexus, "unknown"} {
		if got := SiteAppPersonalLogin(slug, address); got != address {
			t.Errorf("unexpected login rewrite for %s", slug)
		}
	}
}

func TestSiteAppCatalog(t *testing.T) {
	for _, slug := range []string{SiteAppOnes, SiteAppConfluence, SiteAppSonarQube, SiteAppDevOps, SiteAppRBT, SiteAppNexus} {
		spec, ok := siteAppBySlug(slug)
		if !ok {
			t.Fatalf("siteAppBySlug(%q) not found", slug)
		}
		if spec.Name == "" || spec.Host == "" || len(spec.Adapters) == 0 {
			t.Errorf("site app %q is incomplete: %+v", slug, spec)
		}
		if got := SiteAppDefaultSite(slug); got != "https://"+spec.Host {
			t.Errorf("SiteAppDefaultSite(%q) = %q", slug, got)
		}
	}
	if _, ok := siteAppBySlug("not-an-app"); ok {
		t.Fatal("unknown slug accepted")
	}
	ones, _ := siteAppBySlug(SiteAppOnes)
	if len(ones.Adapters) != 2 || ones.Adapters[0] != "ones" || ones.Adapters[1] != "ones-wiki" {
		t.Errorf("ones adapters = %v, want [ones ones-wiki]", ones.Adapters)
	}
	if _, ok := Curated("sonarqube"); !ok {
		t.Error("sonarqube should be curated so it appears in popular apps")
	}
	for _, slug := range []string{"devops", "rbt"} {
		if _, ok := Curated(slug); !ok {
			t.Errorf("%s should be curated so it appears in popular apps", slug)
		}
	}
	if _, ok := Curated("nexus"); !ok {
		t.Error("nexus should be curated so it appears in popular apps")
	}
	devops, _ := siteAppBySlug(SiteAppDevOps)
	if devops.Host != "devops.poissonsoft.com" || len(devops.Adapters) != 1 || devops.Adapters[0] != "devops" {
		t.Errorf("devops site app = %+v", devops)
	}
	rbt, _ := siteAppBySlug(SiteAppRBT)
	if rbt.Host != "rb.poissonsoft.com" || len(rbt.Adapters) != 1 || rbt.Adapters[0] != "rbt" {
		t.Errorf("rbt site app = %+v", rbt)
	}
	nexus, _ := siteAppBySlug(SiteAppNexus)
	if nexus.Host != "nexus.poissonsoft.com" || len(nexus.Adapters) != 1 || nexus.Adapters[0] != "nexus" {
		t.Errorf("nexus site app = %+v", nexus)
	}
	if _, ok := Curated("jira"); ok {
		t.Error("jira should not be curated so it is hidden from popular apps")
	}
}

func TestNormalizeSiteURL(t *testing.T) {
	ones, _ := siteAppBySlug(SiteAppOnes)
	cases := []struct {
		raw     string
		want    string
		wantErr bool
	}{
		{"", "https://ones.poissonsoft.com", false},
		{"https://ones.poissonsoft.com/", "https://ones.poissonsoft.com", false},
		{"https://ONES.poissonsoft.com", "https://ones.poissonsoft.com", false},
		{"http://ones.poissonsoft.com", "", true},
		{"https://evil.example.com", "", true},
		{"https://ones.poissonsoft.com/path?x=1", "", true},
		{"https://user:pass@ones.poissonsoft.com", "", true},
	}
	for _, tc := range cases {
		got, err := normalizeSiteURL(ones, tc.raw)
		if (err != nil) != tc.wantErr {
			t.Errorf("normalizeSiteURL(%q) error = %v, wantErr %v", tc.raw, err, tc.wantErr)
			continue
		}
		if got != tc.want {
			t.Errorf("normalizeSiteURL(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestSiteToolSlug(t *testing.T) {
	cases := []struct {
		app, tool, want string
	}{
		{"ones", "who_am_i", "ONES_WHO_AM_I"},
		{"ones", "wiki-read-page", "ONES_WIKI_READ_PAGE"},
		{"confluence", "confluence_get_page", "CONFLUENCE_CONFLUENCE_GET_PAGE"},
		{"sonarqube", "search_sonar_issues_in_projects", "SONARQUBE_SEARCH_SONAR_ISSUES_IN_PROJECTS"},
	}
	for _, tc := range cases {
		if got := siteToolSlug(tc.app, tc.tool); got != tc.want {
			t.Errorf("siteToolSlug(%q, %q) = %q, want %q", tc.app, tc.tool, got, tc.want)
		}
	}
}

func TestSiteToolTags(t *testing.T) {
	for _, tc := range []struct {
		annotations map[string]any
		want        []string
	}{
		{map[string]any{"readOnlyHint": true}, []string{"readOnlyHint"}},
		{map[string]any{"destructiveHint": true, "readOnlyHint": false}, []string{"destructiveHint"}},
		{map[string]any{"destructiveHint": true, "readOnlyHint": true}, []string{"destructiveHint", "readOnlyHint"}},
		{map[string]any{"readOnlyHint": false}, nil},
		{map[string]any{"readOnlyHint": "true"}, nil},
		{nil, nil},
	} {
		if got := siteToolTags(tc.annotations); !slices.Equal(got, tc.want) {
			t.Errorf("siteToolTags(%v) = %v, want %v", tc.annotations, got, tc.want)
		}
	}
}

// Tools whose names carry no known verb rely on the adapter's annotations to
// stay usable by an agent limited to reading.
func TestSiteToolsAtReadLevel(t *testing.T) {
	readOnly, writes := map[string]any{"readOnlyHint": true}, map[string]any{"readOnlyHint": false}
	for _, tc := range []struct {
		app, tool   string
		annotations map[string]any
		class       string
		policy      string
	}{
		{"ones", "wiki_tool_info", readOnly, ClassRead, PolicyAllow},
		{"ones", "wiki_operation_status", readOnly, ClassRead, PolicyAllow},
		{"confluence", "confluence_sync_pages", readOnly, ClassRead, PolicyAllow},
		{"ones", "wiki_read_page", readOnly, ClassRead, PolicyAllow},
		{"ones", "wiki_edit_page", writes, ClassWrite, PolicyBlock},
		{"rbt", "reviewboard_ship_it", writes, ClassSend, PolicyBlock},
		{"ones", "unannotated_thing", nil, ClassSend, PolicyBlock},
		{"ones", "wiki_reset", map[string]any{"destructiveHint": true}, ClassDelete, PolicyBlock},
	} {
		class := Classify(tc.app, siteToolSlug(tc.app, tc.tool), siteToolTags(tc.annotations))
		if class != tc.class {
			t.Errorf("%s class = %q, want %q", tc.tool, class, tc.class)
		}
		if got := Decide(tc.app, LevelRead, class, ""); got != tc.policy {
			t.Errorf("%s at read level = %q, want %q", tc.tool, got, tc.policy)
		}
	}
}

func TestSiteAdapterAuth(t *testing.T) {
	conn := siteAppConnection{Username: "alice", Password: "pw", McpToken: "mcp-token", AccessToken: "sonar-token"}
	if auth := siteAdapterAuth(conn, "ones"); auth.Mode != "personal" || auth.PAT != "mcp-token" || auth.Username != "" || auth.Secret != "" {
		t.Errorf("ones auth = %+v, want PAT only", auth)
	}
	if auth := siteAdapterAuth(conn, "ones-wiki"); auth.Mode != "personal" || auth.PAT != "" || auth.Username != "alice" || auth.Secret != "pw" {
		t.Errorf("ones-wiki auth = %+v, want basic login", auth)
	}
	conn.AccessToken = ""
	if auth := siteAdapterAuth(conn, "confluence"); auth.Username != "alice" || auth.Secret != "pw" || auth.PAT != "" {
		t.Errorf("confluence auth = %+v, want basic login", auth)
	}
	conn.AccessToken = "confluence-pat"
	if auth := siteAdapterAuth(conn, "confluence"); auth.Token != "confluence-pat" || auth.Username != "alice" || auth.Secret != "pw" || auth.PAT != "" {
		t.Errorf("confluence token auth = %+v, want basic login plus cached token", auth)
	}
	patOnly := siteAppConnection{Username: "alice", AccessToken: "confluence-pat"}
	if auth := siteAdapterAuth(patOnly, "confluence"); auth.PAT != "confluence-pat" || auth.Token != "" || auth.Username != "" || auth.Secret != "" {
		t.Errorf("confluence PAT auth = %+v, want PAT only", auth)
	}
	conn.AccessToken = "devops-token"
	if auth := siteAdapterAuth(conn, "devops"); auth.Token != "devops-token" || auth.Username != "alice" || auth.Secret != "pw" {
		t.Errorf("devops auth = %+v, want basic login plus cached token", auth)
	}
	conn.AccessToken = "sonar-token"
	if auth := siteAdapterAuth(conn, "sonarqube"); auth.Username != "alice" || auth.Secret != "pw" || auth.Token != "sonar-token" {
		t.Errorf("sonarqube auth = %+v, want basic login plus cached token", auth)
	}
	if auth := siteAdapterAuth(conn, "nexus"); auth.Username != "alice" || auth.Secret != "pw" || auth.PAT != "" || auth.Token != "" {
		t.Errorf("nexus auth = %+v, want basic login", auth)
	}
	// Without an MCP token, Ones falls back to the domain login.
	conn.McpToken = ""
	if auth := siteAdapterAuth(conn, "ones"); auth.PAT != "" || auth.Username != "alice" {
		t.Errorf("ones fallback auth = %+v", auth)
	}
}

func TestSiteAdapterAllowed(t *testing.T) {
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "")
	relay := "11111111-1111-1111-1111-111111111111"
	if !siteAdapterAllowed(relay, "ones") {
		t.Error("built-in adapter should be allowed by default")
	}
	if !siteAdapterAllowed(relay, "nexus") {
		t.Error("nexus should be allowed by default")
	}
	if siteAdapterAllowed(relay, "custom") {
		t.Error("unknown adapter must not be allowed")
	}
	if siteAdapterAllowed("not-a-uuid", "ones") {
		t.Error("invalid relay id must not be allowed")
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"`+relay+`":[]}`)
	if siteAdapterAllowed(relay, "ones") {
		t.Error("explicitly empty station binding must opt out")
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"*":["adapter:ones"]}`)
	if !siteAdapterAllowed("22222222-2222-2222-2222-222222222222", "ones") {
		t.Error("wildcard binding should allow ones")
	}
	for _, adapter := range []string{"devops", "rbt"} {
		if !siteAdapterAllowed(relay, adapter) {
			t.Errorf("built-in adapter %s should be allowed by default", adapter)
		}
	}
}

func TestSiteToolCacheKey(t *testing.T) {
	id := pgtype.UUID{Bytes: [16]byte{1}, Valid: true}
	relay := pgtype.UUID{Bytes: [16]byte{2}, Valid: true}
	a := siteToolCacheKey(id, 1, relay)
	b := siteToolCacheKey(id, 2, relay)
	c := siteToolCacheKey(id, 1, pgtype.UUID{})
	if a == b || a == c {
		t.Errorf("cache keys collide: %q %q %q", a, b, c)
	}
}

func TestSiteAppOnesAdapterAuthReusesStoredTokens(t *testing.T) {
	conn := siteAppConnection{Username: "alice", Password: "pw", McpToken: "mcp-token", ApiKey: "api-key"}
	if got := siteAdapterAuth(conn, "ones"); got.PAT != "mcp-token" || got.Username != "" || got.Secret != "" {
		t.Fatalf("ones auth = %+v, want the stored MCP token", got)
	}
	if got := siteAdapterAuth(conn, "ones-wiki"); got.PAT != "api-key" || got.Username != "" || got.Secret != "" {
		t.Fatalf("ones-wiki auth = %+v, want the stored personal API key", got)
	}
	conn.ApiKey = ""
	if got := siteAdapterAuth(conn, "ones-wiki"); got.Username != "alice" || got.Secret != "pw" || got.PAT != "" {
		t.Fatalf("legacy ones-wiki auth = %+v, want the password fallback", got)
	}
}

func TestVerifyConfluencePATRefreshesAnExpiredToken(t *testing.T) {
	var gotAuth [4]string
	s := &Service{site: &siteAppSupport{run: func(ctx context.Context, adapter, username, secret, token, pat string, rpc json.RawMessage) (json.RawMessage, string, error) {
		gotAuth = [4]string{adapter, username, secret, token}
		return json.RawMessage(`{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\"access_token\":\"fresh-pat\"}"}]}}`), "", nil
	}}}
	conn := siteAppConnection{AppSlug: SiteAppConfluence, Username: "alice", Password: "pw", AccessToken: "expired-pat"}
	tokens, err := s.verifyConfluencePAT(context.Background(), conn)
	if err != nil {
		t.Fatalf("verifyConfluencePAT: %v", err)
	}
	if gotAuth != [4]string{"confluence", "alice", "pw", "expired-pat"} {
		t.Fatalf("adapter auth = %#v, want the domain login plus the stored token", gotAuth)
	}
	if tokens.AccessToken != "fresh-pat" {
		t.Fatalf("tokens = %+v, want the reissued personal access token", tokens)
	}
}
