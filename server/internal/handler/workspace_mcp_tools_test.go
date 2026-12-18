package handler

import (
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/mcpprobe"
)

func TestWorkspaceMcpToolsCacheExpires(t *testing.T) {
	cache := mcpToolsCache{entries: map[string]mcpToolsCacheEntry{}}
	now := time.Now()
	cache.put("server\x001", []mcpprobe.Tool{{Name: "a"}}, now)
	if tools, ok := cache.get("server\x001", now.Add(workspaceMcpToolsTTL-time.Nanosecond)); !ok || len(tools) != 1 || tools[0].Name != "a" {
		t.Fatal("fresh listing not reused")
	}
	if _, ok := cache.get("server\x002", now); ok {
		t.Fatal("listing reused after the server changed")
	}
	if _, ok := cache.get("server\x001", now.Add(workspaceMcpToolsTTL)); ok {
		t.Fatal("expired listing reused")
	}
	cache.put("other", nil, now.Add(workspaceMcpToolsTTL))
	if len(cache.entries) != 1 {
		t.Fatal("expired entries were not pruned")
	}
}
