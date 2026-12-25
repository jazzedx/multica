package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/multica-ai/multica/server/internal/cli"
)

func TestActorDisplayLookupNamesColleaguesPersonalCopies(t *testing.T) {
	calls := map[string]int{}
	hasEndpoint := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls[r.URL.Path]++
		switch {
		case r.URL.Path == "/api/agents":
			json.NewEncoder(w).Encode([]map[string]any{{"id": "agent-1", "name": "CodeBot"}})
		case r.URL.Path == "/api/agents/personal-copies" && hasEndpoint:
			json.NewEncoder(w).Encode([]map[string]any{{"id": "copy-1", "name": "Reviewer · Alex"}, {"id": "agent-1", "name": "stale"}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	client := cli.NewAPIClient(srv.URL, "ws-1", "test-token")

	lookup := loadActorDisplayLookup(context.Background(), client)
	if got := lookup.agent("agent-1"); got != "CodeBot" || calls["/api/agents/personal-copies"] != 0 {
		t.Fatalf("a listed agent = %q after %v", got, calls)
	}
	if got := formatAssignee(map[string]any{"assignee_type": "agent", "assignee_id": "copy-1"}, lookup); got != "agent:Reviewer · Alex" {
		t.Fatalf("assignee = %q", got)
	}
	if got := lookup.agent("copy-1"); got != "Reviewer · Alex" {
		t.Fatalf("run agent = %q", got)
	}
	if got := lookup.agent("gone"); got != "gone" || calls["/api/agents/personal-copies"] != 1 {
		t.Fatalf("unknown agent = %q after %v", got, calls)
	}

	hasEndpoint = false
	older := loadActorDisplayLookup(context.Background(), client)
	if got := older.agent("copy-1"); got != "copy-1" {
		t.Fatalf("against an older server = %q", got)
	}
}
