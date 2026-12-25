package handler

import (
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/pullrequest"
)

func TestGitlabActivityAPIPath(t *testing.T) {
	got := gitlabActivityAPIPath(4242, "/repository/commits?page=1&per_page=25&stat=true&with_stats=true")
	if got != "projects/4242/repository/commits?page=1&per_page=25&stat=true&with_stats=true" {
		t.Fatalf("path = %q", got)
	}
	if got := gitlabActivityAPIPath(7, "/merge_requests/23/diffs?page=1&per_page=25"); got != "projects/7/merge_requests/23/diffs?page=1&per_page=25" {
		t.Fatalf("nested path = %q", got)
	}
}

func TestGitlabProjectIDFromList(t *testing.T) {
	data := []byte(`[{"id":11,"path_with_namespace":"inteplm-v20/inteplm-basic-v20"},{"id":12,"path_with_namespace":"other/inteplm-basic-v20"}]`)
	if id, ok, rows := gitlabProjectIDFromList(data, "inteplm-v20/inteplm-basic-v20"); !ok || id != 11 || rows != 2 {
		t.Fatalf("exact match = %d %v %d", id, ok, rows)
	}
	if id, ok, _ := gitlabProjectIDFromList(data, "IntePLM-v20/IntePLM-Basic-V20"); !ok || id != 11 {
		t.Fatalf("case-insensitive match = %d %v", id, ok)
	}
	if id, ok, rows := gitlabProjectIDFromList(data, "inteplm-v20/missing"); ok || id != 0 || rows != 2 {
		t.Fatalf("unexpected match = %d %v %d", id, ok, rows)
	}
	if id, ok, _ := gitlabProjectIDFromList([]byte(`not json`), "inteplm-v20/inteplm-basic-v20"); ok || id != 0 {
		t.Fatalf("malformed list = %d %v", id, ok)
	}
	if id, ok, _ := gitlabProjectIDFromList([]byte(`[{"id":0,"path_with_namespace":"inteplm-v20/inteplm-basic-v20"}]`), "inteplm-v20/inteplm-basic-v20"); ok || id != 0 {
		t.Fatalf("invalid id accepted = %d %v", id, ok)
	}
}

func TestActivityAPIResponse(t *testing.T) {
	res := activityAPIResponse(pullrequest.APIResult{
		Status:  http.StatusOK,
		Headers: map[string]string{"x-next-page": "2", "link": `<https://gitlab.test/next>; rel="next"`},
		Body:    []byte(`[{"id":"abc"}]`),
	})
	if res.StatusCode != http.StatusOK || res.Header.Get("Content-Type") != "application/json" || res.Header.Get("X-Next-Page") != "2" || res.Header.Get("Link") == "" {
		t.Fatalf("unexpected response metadata: %d %v", res.StatusCode, res.Header)
	}
	body, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || string(body) != `[{"id":"abc"}]` {
		t.Fatalf("body = %q, %v", body, err)
	}
	missing := activityAPIResponse(pullrequest.APIResult{Status: http.StatusNotFound, Body: []byte(`{"message":"404 Project Not Found"}`)})
	if missing.StatusCode != http.StatusNotFound {
		t.Fatalf("status = %d", missing.StatusCode)
	}
}

func TestGitlabProjectIDCache(t *testing.T) {
	var cache gitlabProjectIDCache
	now := time.Now()
	if id, ok := cache.get("k", now); ok || id != 0 {
		t.Fatalf("empty cache returned %d %v", id, ok)
	}
	cache.put("k", 42, now)
	if id, ok := cache.get("k", now); !ok || id != 42 {
		t.Fatalf("cached id = %d %v", id, ok)
	}
	if cache.requiresNumeric("k", now) {
		t.Fatal("numeric-only set before any path failure")
	}
	cache.setNumericOnly("k", now)
	if !cache.requiresNumeric("k", now) {
		t.Fatal("numeric-only not remembered")
	}
	if cache.requiresNumeric("k", now.Add(gitlabProjectIDTTL+time.Second)) {
		t.Fatal("numeric-only outlived its TTL")
	}
	if id, ok := cache.get("k", now.Add(gitlabProjectIDTTL+time.Second)); ok || id != 0 {
		t.Fatalf("expired id returned %d %v", id, ok)
	}
}

func TestActivityRelayProviderRateLimited(t *testing.T) {
	json := activityAPIResponse(pullrequest.APIResult{Status: 429, Body: []byte(`{"message":"Retry later"}`)})
	if !activityRelayProviderRateLimited(json) {
		t.Fatal("code host 429 JSON treated as a busy station")
	}
	busy := &http.Response{StatusCode: 429, Header: http.Header{"Content-Type": []string{"application/octet-stream"}}}
	if activityRelayProviderRateLimited(busy) {
		t.Fatal("busy station 429 treated as a code host limit")
	}
}
