package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestRepositoryActivityOriginCounts(t *testing.T) {
	var hist repoactivity.History
	err := json.Unmarshal([]byte(`{"commits":[
		{"committed_at":"2026-01-01T00:00:00Z","author":"A","origin":"multica","additions":1},
		{"committed_at":"2026-01-01T01:00:00Z","author":"A","origin":"ai_outside"},
		{"committed_at":"2026-01-02T00:00:00Z","author":"B","origin":"other","upstream":true},
		{"committed_at":"2026-01-02T00:00:00Z","author":"A","origin":"multica","parents":["p1","p2"]},
		{"committed_at":"2026-01-02T00:00:00Z","author":"B","origin":"other"},
		{"committed_at":"2026-01-02T00:00:00Z","author":"B","origin":""}],
		"merges":[{"merged_at":"2026-01-02T00:00:00Z","author":"B","origin":"multica","additions":0}]}`), &hist)
	if err != nil {
		t.Fatal(err)
	}
	field := func(row any, name string) string {
		t.Helper()
		data, _ := json.Marshal(row)
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(data, &obj); err != nil {
			t.Fatal(err)
		}
		return string(obj[name])
	}
	const all = `{"ai_outside":1,"multica":1,"multica_inferred":0,"other":1,"scope":3}`
	const dayOne = `{"ai_outside":1,"multica":1,"multica_inferred":0,"other":0,"scope":2}`
	const dayTwo = `{"ai_outside":0,"multica":0,"multica_inferred":0,"other":1,"scope":1}`
	a := activityQuery{page: 1, size: 20}
	view := activityOverview(hist, a)
	if got := canonJSON(view["origin"]); got != all {
		t.Fatalf("origin = %s, want %s", got, all)
	}
	// Totals cover the whole window, not the page.
	a.size = 1
	view = activityOverview(hist, a)
	buckets := view["buckets"].([]*activityBucket)
	if canonJSON(buckets[0].Origin) != dayOne || canonJSON(buckets[1].Origin) != dayTwo {
		t.Fatalf("bucket origins = %s / %s", field(buckets[0], "origin"), field(buckets[1], "origin"))
	}
	// Authors are sorted by commits, so B (three rows) comes before A.
	authors := view["authors"].([]*activityContributor)
	if field(authors[0], "name") != `"B"` || canonJSON(authors[0].Origin) != dayTwo || field(authors[1], "name") != `"A"` || canonJSON(authors[1].Origin) != dayOne {
		t.Fatalf("author origins = %s / %s", field(authors[0], "origin"), field(authors[1], "origin"))
	}
	for _, c := range view["contributors"].([]*activityContributor) {
		if field(c, "origin") == "" {
			t.Fatalf("contributor without origin counts: %+v", c)
		}
	}
	// The existing fields keep their semantics: upstream and empty origins
	// are rows like any other, merges are not commits.
	if field(view["summary"], "commits") != "6" || field(view["summary"], "upstream_commits") != "1" || field(view["summary"], "merges") != "1" {
		t.Fatalf("summary = %s (want 6 commits, 1 upstream, 1 merge)", canonJSON(view["summary"]))
	}
	// The merge commit is still a row of the commit list; only the origin
	// scope leaves it out, so the totals above did not change.
	// The merge commit is still a row of the commit list; only the origin
	// scope leaves it out.
	if got := canonJSON(view["origin"]); got != all {
		t.Fatalf("origin with a merge commit listed = %s, want %s", got, all)
	}
	empty := activityOverview(repoactivity.History{Partial: true}, a)
	if got := field(empty["origin"], "scope"); got != "0" {
		t.Fatalf("empty window origin = %s", field(empty, "origin"))
	}
}

func TestRepositoryActivityOrigin(t *testing.T) {
	box := withVCSBox(t)
	inferred, pushed, ai, plain := strings.Repeat("a", 40), strings.Repeat("b", 40), strings.Repeat("c", 40), strings.Repeat("d", 40)
	parent := strings.Repeat("0", 40)
	stamp := "2026-03-04T10:00:00Z"
	at, err := time.Parse(time.RFC3339, stamp)
	if err != nil {
		t.Fatal(err)
	}
	row := func(sha, author, message string) string {
		return fmt.Sprintf(`{"sha":%q,"commit":{"author":{"name":%q},"committer":{"date":%q},"message":%q},"parents":[{"sha":%q}],"stats":{"additions":1,"deletions":0}}`, sha, author, stamp, message, parent)
	}
	var compares atomic.Int32
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/repos/org/repo/commits":
			fmt.Fprint(w, "["+strings.Join([]string{
				row(inferred, "Handler Test User", "inferred"),
				row(pushed, "Someone Else", "pushed"),
				row(ai, "Someone Else", "assisted\n\nCo-authored-by: Claude Opus 5.5 <noreply@anthropic.com>"),
				row(plain, "Someone Else", "plain"),
			}, ",")+"]")
		case "/api/v1/repos/org/repo/pulls":
			fmt.Fprint(w, "[]")
		case "/api/v1/repos/org/repo/compare/1111111...bbbbbbb":
			compares.Add(1)
			fmt.Fprintf(w, `{"commits":[{"sha":%q}]}`, pushed)
		case "/api/v1/repos/org/repo/git/commits/" + pushed:
			fmt.Fprint(w, row(pushed, "Someone Else", "pushed"))
		case "/api/v1/repos/org/repo/git/commits/" + pushed + ".diff":
			fmt.Fprint(w, "diff --git a/f b/f\n@@ -0 +1 @@\n+change\n")
		case "/api/v1/repos/org/repo/commits/" + pushed + "/pull":
			http.NotFound(w, r)
		default:
			t.Errorf("unexpected provider path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer host.Close()
	conn := seedVCSConnection(t, context.Background(), box, "gitea", host.URL)
	repos := fmt.Sprintf(`[{"url":%q}]`, host.URL+"/org/repo.git")
	dbfx.Exec(t, `UPDATE workspace SET repos=$1 WHERE id=$2`, repos, testWorkspaceID)
	dbfx.Cleanup(t, `UPDATE workspace SET repos='[]' WHERE id=$1`, testWorkspaceID)
	dbfx.Cleanup(t, `DELETE FROM vcs_connection WHERE id=$1`, conn)

	agent := dbfx.Agent(t, "Origin agent", testRuntimeID)
	// The member's own task was running when the first commit was made.
	dbfx.Task(t, agent, testutil.Cols{"status": "completed", "runtime_id": testRuntimeID,
		"started_at": at.Add(-5 * time.Minute), "completed_at": at.Add(5 * time.Minute), "initiator_user_id": testUserID})
	// Another task pushed the second commit's range; nobody of that name
	// authored it, so only the push echo can confirm it.
	pushTask := dbfx.Task(t, agent, testutil.Cols{"status": "completed", "runtime_id": testRuntimeID,
		"started_at": at.Add(-10 * time.Minute), "completed_at": at.Add(10 * time.Minute)})
	dbfx.Exec(t, `INSERT INTO task_message (task_id, seq, type, output, created_at) VALUES ($1, 1, 'tool_result', $2, $3)`,
		pushTask, "To "+host.URL+"/org/repo.git\n   1111111..bbbbbbb  agent/origin-agent/x -> agent/origin-agent/x\n", at.Add(5*time.Minute))
	// A task of another workspace's agent, initiated by a member whose name
	// the third commit carries, must not leak into this workspace's origins.
	eve := dbfx.User(t, "Someone Else", "origin-eve@example.invalid")
	other := dbfx.Workspace(t, "origin other", "origin-other")
	dbfx.Member(t, other, eve, "member")
	otherAgent := dbfx.Agent(t, "Other origin agent", "", testutil.Cols{"workspace_id": other, "owner_id": eve})
	dbfx.Task(t, otherAgent, testutil.Cols{"status": "completed",
		"started_at": at.Add(-time.Hour), "completed_at": at.Add(time.Hour), "initiator_user_id": eve})

	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(testHandler.Queries, "id"))
		testHandler.RegisterRepositoryActivity(r)
	})
	get := func(path string) map[string]any {
		t.Helper()
		req := newRequest("GET", path, nil)
		req.Header.Set("X-User-ID", testUserID)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != 200 {
			t.Fatalf("%s: got %d %s", path, w.Code, w.Body.String())
		}
		var data map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &data); err != nil {
			t.Fatal(err)
		}
		return data
	}
	prefix := "/api/workspaces/" + testWorkspaceID + "/repository-activity"
	ref := get(prefix)["repositories"].([]any)[0].(map[string]any)["id"].(string)
	path := prefix + "/" + ref + "?since=" + at.Add(-time.Hour).Format(time.RFC3339) + "&until=" + at.Add(time.Hour).Format(time.RFC3339)
	hist := get(path)
	want := map[string]string{inferred: "multica_inferred", pushed: "multica", ai: "ai_outside", plain: "other"}
	kinds := map[string]string{}
	for _, item := range hist["commits"].([]any) {
		c := item.(map[string]any)
		kinds[c["sha"].(string)] = c["origin"].(string)
		if c["attribution"] != "unattributed" {
			t.Errorf("%s: attribution = %v, the existing field must not change", c["sha"], c["attribution"])
		}
	}
	for sha, origin := range want {
		if kinds[sha] != origin {
			t.Errorf("commit %s origin = %q, want %q", sha, kinds[sha], origin)
		}
	}
	const totals = `{"ai_outside":1,"multica":1,"multica_inferred":1,"other":1,"scope":4}`
	if got := canonJSON(hist["origin"]); got != totals {
		t.Errorf("origin = %s, want %s", got, totals)
	}
	buckets := hist["buckets"].([]any)
	if len(buckets) != 1 {
		t.Fatalf("buckets = %v", buckets)
	}
	if got := canonJSON(buckets[0].(map[string]any)["origin"]); got != totals {
		t.Errorf("bucket origin = %s, want %s", got, totals)
	}
	authors := map[string]json.RawMessage{}
	for _, item := range hist["authors"].([]any) {
		a := item.(map[string]any)
		authors[a["name"].(string)] = json.RawMessage(canonJSON(a["origin"]))
	}
	if string(authors["Handler Test User"]) != `{"ai_outside":0,"multica":0,"multica_inferred":1,"other":0,"scope":1}` ||
		string(authors["Someone Else"]) != `{"ai_outside":1,"multica":1,"multica_inferred":0,"other":1,"scope":3}` {
		t.Errorf("author origins = %q / %q", authors["Handler Test User"], authors["Someone Else"])
	}
	if compares.Load() != 1 {
		t.Errorf("compare requests = %d, want 1", compares.Load())
	}
	// The commit detail carries the same origin, and the window asks the host
	// for the range once more only because the detail is a different window.
	detail := get(prefix + "/" + ref + "/commits/" + pushed)["commit"].(map[string]any)
	if detail["origin"] != "multica" {
		t.Errorf("detail origin = %v, want multica", detail["origin"])
	}
}

// canonJSON renders v the way a decoded JSON object is rendered, so origin
// objects compare by content whatever order their keys were produced in.
func canonJSON(v any) string {
	data, _ := json.Marshal(v)
	var obj map[string]any
	if err := json.Unmarshal(data, &obj); err != nil {
		return string(data)
	}
	out, _ := json.Marshal(obj)
	return string(out)
}
