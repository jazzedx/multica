package handler

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestMcpAdapterOfReportsOnlyBuiltInAdapters(t *testing.T) {
	cases := map[string]string{
		`{"type":"relay-adapter","adapter":"confluence"}`: "confluence",
		`{"type":"relay-adapter","adapter":"ones-wiki"}`:  "ones-wiki",
		`{"type":"relay-adapter","adapter":"sonarqube"}`:  "sonarqube",
		`{"type":"relay-adapter","adapter":"unknown"}`:    "",
		`{"type":"http","url":"https://example.test"}`:    "",
		`{"type":"relay-adapter"}`:                        "",
		`not json`:                                        "",
	}
	for config, want := range cases {
		if got := mcpAdapterOf(json.RawMessage(config)); got != want {
			t.Fatalf("mcpAdapterOf(%s) = %q, want %q", config, got, want)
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
