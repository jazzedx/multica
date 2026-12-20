package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/serverconn"
)

func TestWorkspaceServerListedSampleBoundaries(t *testing.T) {
	now := time.Now().UTC()
	for _, tc := range []struct {
		status string
		age    time.Duration
		valid  bool
	}{
		{"available", 0, true}, {"partial", time.Second, true}, {"stale", serverSampleTTL - time.Nanosecond, true},
		{"unavailable", time.Second, true}, {"available", serverSampleTTL, false}, {"available", -time.Second, false},
		{"incompatible", time.Second, false},
		// The sampler refreshes a server once per interval; the sample it wrote
		// last must still be served until the next one is due, plus margin.
		{"available", serverSamplerInterval + 10*time.Second, true},
	} {
		raw, err := json.Marshal(serverconn.Sample{Status: tc.status, SampledAt: now.Add(-tc.age)})
		if err != nil {
			t.Fatal(err)
		}
		if (listedSample(raw, now) != nil) != tc.valid {
			t.Errorf("status=%s age=%v want valid=%t", tc.status, tc.age, tc.valid)
		}
	}
	for _, raw := range [][]byte{nil, []byte("{"), []byte("null"), []byte(`{"status":"available","sampled_at":"bad"}`), bytes.Repeat([]byte("x"), maxListedSampleBytes+1)} {
		if listedSample(raw, now) != nil {
			t.Error("invalid reading accepted")
		}
	}
}

func TestWorkspaceServerListFreshSamples(t *testing.T) {
	ctx := context.Background()
	tx, err := testPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `CREATE TEMPORARY TABLE workspace_server (LIKE public.workspace_server INCLUDING ALL) ON COMMIT DROP`); err != nil {
		t.Fatal(err)
	}
	h := &Handler{DB: tx, Queries: testHandler.Queries}
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(h.Queries, "id"))
		r.Get("/servers", h.ListWorkspaceServers)
	})
	const hidden = "must-not-leak"
	add := func(ws, name string, sample any) {
		t.Helper()
		target := serverconn.Target{Name: name, Protocol: "ssh", Host: "test.example", Port: 22, Username: "fixture", AuthType: "password"}
		if _, err := tx.Exec(ctx, `INSERT INTO workspace_server(workspace_id,id,target,credential,sample) VALUES($1,$2,$3,$4,$5)`, ws, uuid.NewString(), target, []byte(hidden), sample); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now().UTC()
	cached := map[string]any{"sampled_at": now, "status": "available", "cpu_percent": 98, "extra": hidden}
	add(testWorkspaceID, "A", cached)
	add(testWorkspaceID, "B", serverconn.Sample{Status: "available", SampledAt: now.Add(-serverSampleTTL - time.Second)})
	add(testWorkspaceID, "C", map[string]any{"status": "available", "sampled_at": false})
	add(testWorkspaceID, "D", nil)
	add(testWorkspaceID, "E", map[string]any{"status": "available", "sampled_at": now, "reason": strings.Repeat("x", maxListedSampleBytes)})
	add(testWorkspaceID, "F", serverconn.Sample{Status: "stale", SampledAt: now})
	add(uuid.NewString(), "other workspace", cached)
	path := "/api/workspaces/" + testWorkspaceID + "/servers"
	list := func(suffix string, expectedNext string) []serverListEntry {
		t.Helper()
		r := newRequest(http.MethodGet, path+suffix, nil)
		r.Header.Set("X-User-ID", testUserID)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != http.StatusOK || w.Header().Get("X-Next-Offset") != expectedNext || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: %d %s", suffix, w.Code, w.Body.String())
		}
		if strings.Contains(w.Body.String(), hidden) || strings.Contains(w.Body.String(), "other workspace") {
			t.Fatal("unexpected field or server")
		}
		if suffix == "" && strings.Contains(w.Body.String(), `"sample"`) {
			t.Fatal("default inventory changed")
		}
		var rows []serverListEntry
		if err := json.Unmarshal(w.Body.Bytes(), &rows); err != nil {
			t.Fatal(err)
		}
		return rows
	}
	if rows := list("", ""); len(rows) != 6 {
		t.Fatalf("got %d servers", len(rows))
	}
	page := list("?include_samples=true&limit=4", "4")
	if len(page) != 4 || page[0].Name != "A" || page[0].Sample == nil || page[0].Sample.CPU == nil || *page[0].Sample.CPU != 98 {
		t.Fatalf("first %v", page)
	}
	for _, entry := range page[1:] {
		if entry.Sample != nil {
			t.Errorf("invalid sample for %s", entry.Name)
		}
	}
	last := list("?include_samples=true&limit=4&offset=4", "")
	if len(last) != 2 || last[0].Sample != nil || last[1].Sample == nil || last[1].Sample.Status != "stale" {
		t.Fatalf("last %v", last)
	}
	var changed int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM workspace_server WHERE sample->>'reason'='credential_key_unavailable'`).Scan(&changed); err != nil || changed != 0 {
		t.Fatalf("listing must never trigger remote sampling: %v %d", err, changed)
	}
}
