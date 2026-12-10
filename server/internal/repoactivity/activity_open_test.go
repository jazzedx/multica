package repoactivity

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestOpenPullsGitLabUsesOpenedState(t *testing.T) {
	var gotState string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/merge_requests" {
			http.NotFound(w, r)
			return
		}
		gotState = r.URL.Query().Get("state")
		fmt.Fprint(w, `[]`)
	}))
	defer s.Close()
	c := Client{Provider: "gitlab", Base: s.URL, Token: "fixture"}
	merges, partial, err := c.OpenPulls(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if gotState != "opened" {
		t.Fatalf("state=%q want opened", gotState)
	}
	if partial || len(merges) != 0 {
		t.Fatalf("merges=%v partial=%v", merges, partial)
	}
}