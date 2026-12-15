package handler

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestMcpLabelsReportOnlyBuiltInAdapters(t *testing.T) {
	cases := map[string]string{
		`{"type":"relay-adapter","adapter":"confluence"}`: "confluence",
		`{"type":"relay-adapter","adapter":"ones-wiki"}`:  "ones-wiki",
		`{"type":"relay-adapter","adapter":"sonarqube"}`:  "sonarqube",
		`{"type":"relay-adapter","adapter":"unknown"}`:    "",
		`{"type":"http","url":"https://example.test"}`:    "",
		`{"type":"relay-adapter","adapter":42}`:           "",
		`{"type":"http","adapter":"ones"}`:                "",
		`{"type":"relay-adapter"}`:                        "",
		`not json`:                                        "",
	}
	for config, want := range cases {
		if _, got := mcpLabelsOf(json.RawMessage(config)); got != want {
			t.Fatalf("adapter for %s = %q, want %q", config, got, want)
		}
	}
}

func TestNormalizeDocSyncToken(t *testing.T) {
	token, err := normalizeDocSyncToken("  tok-abc  ")
	if err != nil || token != "tok-abc" {
		t.Fatalf("a token is trimmed, got %q, %v", token, err)
	}
	if token, err := normalizeDocSyncToken(""); err != nil || token != "" {
		t.Fatalf("an empty token means the domain account, got %q, %v", token, err)
	}
	for _, bad := range []string{"line\nbreak", "tab\there", strings.Repeat("a", docSyncTokenMaxLen+1)} {
		if _, err := normalizeDocSyncToken(bad); err == nil {
			t.Fatalf("token %q should be refused", bad)
		}
	}
}

// ONES Wiki cannot sync without a personal access token and the team that
// token belongs to. Saving such a source used to succeed and every run then
// failed at the station with an opaque 502, so the connection is checked where
// it is made and where it is used.
func TestDocSyncConnectionProblem(t *testing.T) {
	cases := []struct {
		name     string
		provider string
		token    string
		team     string
		appID    string
		want     string
	}{
		{"complete ones connection", "ones", "tok", "YM4DjGQY", "", ""},
		{"ones without token", "ones", "", "YM4DjGQY", "", "个人访问令牌"},
		{"ones without team", "ones", "tok", "", "", "团队"},
		{"ones with blank fields", "ones", "   ", "  ", "", "个人访问令牌"},
		{"confluence needs no token", "confluence", "", "", "", ""},
		{"feishu application connection", "feishu", "secret", "", "cli_abc", ""},
		{"feishu without a secret", "feishu", "", "", "cli_abc", "App Secret"},
		{"feishu without an app id", "feishu", "secret", "", "", "App ID"},
		{"dingtalk without an app key", "dingtalk", "secret", "", "", "App Key"},
	}
	for _, test := range cases {
		got := docSyncConnectionProblem(test.provider, test.token, test.team, test.appID)
		if test.want == "" {
			if got != "" {
				t.Fatalf("%s: got %q, want no problem", test.name, got)
			}
			continue
		}
		if !strings.Contains(got, test.want) {
			t.Fatalf("%s: got %q, want it to mention %q", test.name, got, test.want)
		}
	}
}

// A station explains a refused read in the body; reporting the status alone
// turned a missing token into "the knowledge base is unavailable".
func TestDocSyncStationErrorReadsTheReason(t *testing.T) {
	if got := docSyncStationError([]byte(`{"error":"  ONES refused the read: no such page  "}`)); got != "ONES refused the read: no such page" {
		t.Fatalf("got %q", got)
	}
	for _, body := range []string{``, `{}`, `not json`, `{"error":"   "}`, `{"error":42}`} {
		if got := docSyncStationError([]byte(body)); got != "" {
			t.Fatalf("body %q: got %q, want none", body, got)
		}
	}
}
