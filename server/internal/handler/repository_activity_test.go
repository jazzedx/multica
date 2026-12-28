package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestRepositoryActivityNullableOverview(t *testing.T) {
	var hist repoactivity.History
	err := json.Unmarshal([]byte(`{"partial":true,"commits":[
		{"committed_at":"2026-01-01T00:00:00Z","author":"A","deletions":2},
		{"committed_at":"2026-01-01T01:00:00Z","author":"A","additions":5,"deletions":0},
		{"committed_at":"2026-01-02T00:00:00Z","author":"B","additions":0,"deletions":1}],
		"merges":[{"merged_at":"2026-01-02T00:00:00Z","author":"B","additions":0}]}`), &hist)
	if err != nil {
		t.Fatal(err)
	}
	a := activityQuery{page: 1, size: 20}
	check := func(row any, fields, want string) {
		t.Helper()
		data, err := json.Marshal(row)
		if err != nil {
			t.Fatal(err)
		}
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(data, &obj); err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, field := range strings.Fields(fields) {
			got = append(got, string(obj[field]))
		}
		if strings.Join(got, " ") != want {
			t.Errorf("%s: got %v for %s, want %s", data, got, fields, want)
		}
	}
	const counts = "commits merges commit_additions commit_deletions merge_additions merge_deletions"
	view := activityOverview(hist, a)
	check(view["summary"], counts, "3 1 null 3 0 null")
	buckets := view["buckets"].([]*activityBucket)
	check(buckets[0], counts, "2 0 null 2 0 0")
	check(buckets[1], counts, "1 1 0 1 0 null")
	people := view["contributors"].([]*activityContributor)
	check(people[0], counts+" additions deletions", "2 0 null 2 0 0 null 2")
	check(people[1], counts+" additions deletions", "1 1 0 1 0 null 0 1")
	check(view["commits"].([]repoactivity.Commit)[0], "additions deletions", "null 2")
	check(view["merges"].([]repoactivity.Merge)[0], "additions deletions", "0 null")
	check(activityOverview(repoactivity.History{Partial: true}, a)["summary"], counts, "0 0 0 0 0 0")
}

func TestRepositoryActivityBucketsHonorTimezone(t *testing.T) {
	var hist repoactivity.History
	if err := json.Unmarshal([]byte(`{"commits":[{"committed_at":"2026-01-01T16:00:00Z","author":"A","additions":1}]}`), &hist); err != nil {
		t.Fatal(err)
	}
	a := activityQuery{page: 1, size: 20}
	utcBuckets := activityOverview(hist, a)["buckets"].([]*activityBucket)
	if len(utcBuckets) != 1 || utcBuckets[0].Date != "2026-01-01" {
		t.Fatalf("UTC buckets = %#v, want 2026-01-01", utcBuckets)
	}
	a.tz = "Asia/Shanghai"
	shBuckets := activityOverview(hist, a)["buckets"].([]*activityBucket)
	if len(shBuckets) != 1 || shBuckets[0].Date != "2026-01-02" {
		t.Fatalf("Asia/Shanghai buckets = %#v, want 2026-01-02", shBuckets)
	}
}

func TestRepositoryActivityRoutes(t *testing.T) {
	box := withVCSBox(t)
	sha := strings.Repeat("a", 40)
	head := strings.Repeat("b", 40)
	stamp := "2026-01-04T05:00:00Z"
	agent := dbfx.Agent(t, "Build agent", testRuntimeID)
	task := dbfx.Task(t, agent, testutil.Cols{"status": "completed", "runtime_id": testRuntimeID})
	branch := "agent/build-agent/" + task[len(task)-12:]
	dbfx.Exec(t, `UPDATE agent_task_queue SET branch_name=$1 WHERE id=$2`, branch, task)
	row := fmt.Sprintf(`{"sha":%q,"commit":{"author":{"name":"original author"},"committer":{"date":%q},"message":"first line\n\nCo-authored-by: vertex-agent <dev@vertex-ai>"},"parents":[{"sha":"parentA"},{"sha":"parentB"}],"stats":{"additions":2,"deletions":1}}`, sha, stamp)
	pr := fmt.Sprintf(`{"number":2,"merged":true,"merged_at":%q,"title":"actual merge","merge_commit_sha":%q,"base":{"repo":{"full_name":"org/repo"}},"head":{"ref":%q,"sha":%q,"repo":{"full_name":"org/repo"}}}`, stamp, sha, branch, head)
	mid := strings.Repeat("c", 40)
	human := strings.Repeat("d", 40)
	orphan := strings.Repeat("e", 40)
	middleRow := strings.Replace(row, sha, mid, 1)
	humanRow := strings.Replace(strings.Replace(row, sha, human, 1), "Co-authored-by: vertex-agent <dev@vertex-ai>", "Human-authored", 1)
	orphanRow := strings.Replace(row, sha, orphan, 1)
	var requests atomic.Int32
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Header.Get("Authorization") != "token tok" {
			t.Error("missing workspace token")
		}
		switch r.URL.Path {
		case "/api/v1/repos/org/repo/commits":
			fmt.Fprint(w, "["+strings.Join([]string{row, row, middleRow, humanRow, orphanRow}, ",")+"]")
		case "/api/v1/repos/org/repo/pulls/2/commits":
			fmt.Fprintf(w, `[{"sha":%q},{"sha":%q},{"sha":%q}]`, mid, human, head)
		case "/api/v1/repos/org/repo/pulls":
			fmt.Fprint(w, "["+pr+"]")
		case "/api/v1/repos/org/repo/commits/" + mid + "/pull":
			http.NotFound(w, r)
		case "/api/v1/repos/org/repo/git/commits/" + mid:
			fmt.Fprint(w, middleRow)
		case "/api/v1/repos/org/repo/git/commits/" + mid + ".diff":
			fmt.Fprint(w, "diff --git a/f b/f\n@@ -0 +1 @@\n+change\n")
		case "/api/v1/repos/org/repo/git/commits/" + sha:
			fmt.Fprint(w, row)
		case "/api/v1/repos/org/repo/commits/" + sha + "/pull":
			fmt.Fprint(w, pr)
		case "/api/v1/repos/org/repo/git/commits/" + sha + ".diff":
			fmt.Fprint(w, "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1,2 @@\n-old\n+new\n+added\ndiff --git a/picture b/picture\nBinary files a/picture and b/picture differ\n")
		default:
			t.Errorf("unexpected provider path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer host.Close()
	conn := seedVCSConnection(t, context.Background(), box, "gitea", host.URL)
	repos := fmt.Sprintf(`[{"url":%q,"description":"selected repo"},{"url":%q}]`, host.URL+"/org/repo.git", host.URL+"/org/repo")
	dbfx.Exec(t, `UPDATE workspace SET repos=$1 WHERE id=$2`, repos, testWorkspaceID)
	dbfx.Cleanup(t, `UPDATE workspace SET repos='[]' WHERE id=$1`, testWorkspaceID)
	dbfx.Cleanup(t, `DELETE FROM vcs_connection WHERE id=$1`, conn)
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(testHandler.Queries, "id"))
		testHandler.RegisterRepositoryActivity(r)
	})
	get := func(path, user string, code int) map[string]any {
		t.Helper()
		req := newRequest("GET", path, nil)
		req.Header.Set("X-User-ID", user)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("%s: got %d %s want %d", path, w.Code, w.Body.String(), code)
		}
		if strings.Contains(w.Body.String(), "token tok") {
			t.Fatal("token leaked")
		}
		var data map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &data); err != nil {
			t.Fatal(err)
		}
		return data
	}
	prefix := "/api/workspaces/" + testWorkspaceID + "/repository-activity"
	list := get(prefix, testUserID, 200)["repositories"].([]any)
	if len(list) != 1 {
		t.Fatal(list)
	}
	ref := list[0].(map[string]any)
	if ref["status"] != "ready" || ref["provider"] != "gitea" {
		t.Fatal(ref)
	}
	path := prefix + "/" + ref["id"].(string)
	hist := get(path+"?since=2026-01-04T00:00:00Z&until=2026-01-05T00:00:00Z", testUserID, 200)
	summary := hist["summary"].(map[string]any)
	for k, want := range map[string]float64{"commits": 4, "merges": 1, "commit_additions": 8, "commit_deletions": 4, "merge_additions": 2, "merge_deletions": 1} {
		if summary[k] != want {
			t.Fatalf("%s=%v", k, summary[k])
		}
	}
	people := hist["contributors"].([]any)
	if len(people) != 3 || people[0].(map[string]any)["agent_id"] != agent || people[0].(map[string]any)["commits"] != float64(2) {
		t.Fatal(people)
	}
	kinds := map[string]string{}
	for _, item := range hist["commits"].([]any) {
		c := item.(map[string]any)
		kinds[c["sha"].(string)] = c["attribution"].(string)
	}
	if kinds[mid] != "agent" || kinds[human] != "unattributed" || kinds[orphan] != "unknown_agent" {
		t.Fatal(kinds)
	}
	if len(hist["buckets"].([]any)) != 1 {
		t.Fatal(hist)
	}
	middleDetail := get(path+"/commits/"+mid, testUserID, 200)
	if middleDetail["commit"].(map[string]any)["agent_id"] != agent {
		t.Fatal(middleDetail)
	}
	detail := path + "/commits/" + sha
	d := get(detail+"?per_page=1", testUserID, 200)
	if d["has_more"] != true || d["commit"].(map[string]any)["agent_id"] != agent {
		t.Fatal(d)
	}
	f := d["files"].([]any)[0].(map[string]any)
	patch := get(detail+"/files/"+f["id"].(string), testUserID, 200)
	if !strings.Contains(patch["patch"].(string), "+added") || strings.Contains(patch["patch"].(string), "picture") {
		t.Fatal(patch)
	}
	second := get(detail+"?per_page=1&page=2", testUserID, 200)
	if second["files"].([]any)[0].(map[string]any)["binary"] != true {
		t.Fatal(second)
	}
	other := dbfx.Workspace(t, "repo activity other", "repo-activity-other", testutil.Cols{"repos": repos})
	dbfx.Member(t, other, testUserID, "member")
	otherPrefix := "/api/workspaces/" + other + "/repository-activity"
	otherRef := get(otherPrefix, testUserID, 200)["repositories"].([]any)[0].(map[string]any)
	if otherRef["id"] == ref["id"] || otherRef["status"] == "ready" {
		t.Fatal(otherRef)
	}
	before := requests.Load()
	get(otherPrefix+"/"+ref["id"].(string), testUserID, 404)
	get(otherPrefix+"/"+otherRef["id"].(string), testUserID, 403)
	guest := dbfx.User(t, "audit guest", "repoactivity-guest@example.invalid")
	dbfx.Member(t, testWorkspaceID, guest, "guest")
	get(prefix, guest, 403)
	get(otherPrefix, guest, 404)
	get(path+"?path=/anything", testUserID, 400)
	get(path+"?command=status", testUserID, 400)
	get(path+"?per_page=1000", testUserID, 400)
	get(path+"?until=2025-01-01T00:00:00Z&since=2026-01-01T00:00:00Z", testUserID, 400)
	get(path+"/commits/main", testUserID, 400)
	dbfx.Exec(t, `DELETE FROM vcs_connection WHERE id=$1`, conn)
	get(path, testUserID, 403)
	if before != requests.Load() {
		t.Fatal("unauthorized request reached provider")
	}
}

func TestRepositoryActivitySourceNormalization(t *testing.T) {
	for _, invalid := range []string{"/srv/repo", "file:///tmp/a/b", "https://forge.test/a/../other", "https://forge.test/a%2fother/b", "https://forge.test/a/b?ref=x", "https://user:password@forge.test/a/b", "https://forge.test/a/b#main"} {
		if _, ok := repositoryURL(invalid); ok {
			t.Errorf("accepted %s", invalid)
		}
	}
	refs := []workspaceRepoRef{{URL: "http://forge.test:3300/o/repo.git"}, {URL: "http://forge.test:3300/o/repo"}, {URL: "https://lab.test/install/group/sub/repo.git"}, {URL: "git@github.com:acme/app.git"}, {URL: "http://forge.test:9999/o/repo"}}
	raw, err := json.Marshal(refs)
	if err != nil {
		t.Fatal(err)
	}
	ws := db.Workspace{ID: parseUUID(testWorkspaceID), Repos: raw}
	conns := []db.VcsConnection{{Provider: "gitea", InstanceUrl: "http://forge.test:3300", AccessTokenEncrypted: "stub"}, {Provider: "gitlab", InstanceUrl: "https://lab.test/install", AccessTokenEncrypted: "stub"}}
	src, err := repositorySources(ws, conns, nil, true)
	if err != nil || len(src) != 4 {
		t.Fatal(src, err)
	}
	if src[0].base != "http://forge.test:3300/api/v1/repos/o/repo" || src[1].base != "https://lab.test/install/api/v4/projects/group%2Fsub%2Frepo" || src[2].Provider != "github" || src[3].Status != "unconfigured" {
		t.Fatal(src)
	}
}
func TestRepositoryActivityGitHubReadGrant(t *testing.T) {
	var posts, revocations atomic.Int32
	inst := withQoderGitHubApp(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPost:
			posts.Add(1)
			var body struct {
				Repositories []string          `json:"repositories"`
				Permissions  map[string]string `json:"permissions"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Repositories) != 1 || body.Repositories[0] != "app" || len(body.Permissions) != 3 || body.Permissions["contents"] != "read" || body.Permissions["metadata"] != "read" || body.Permissions["pull_requests"] != "read" {
				t.Errorf("unexpected read grant %+v %v", body, err)
			}
			writeJSON(w, 201, map[string]any{"token": "test-installation", "repositories": []any{map[string]any{"name": "app", "owner": map[string]string{"login": "acme"}}}})
		case http.MethodDelete:
			if r.URL.Path != "/installation/token" {
				t.Error(r.URL.Path)
			}
			revocations.Add(1)
			w.WriteHeader(204)
		default:
			t.Error(r.Method)
		}
	})
	c, done, err := testHandler.activityClient(context.Background(), repositorySource{Provider: "github", Status: "ready", Name: "acme/app", installations: []int64{inst}})
	if err != nil || c.Token != "test-installation" {
		t.Fatalf("grant unavailable %v", err)
	}
	done()
	if posts.Load() != 1 || revocations.Load() != 1 {
		t.Fatal("grant/revocation count mismatch")
	}
}

func TestStandaloneSSHActivitySources(t *testing.T) {
	refs := []workspaceRepoRef{
		{URL: "ssh://reader@FORGE.test:2222/widget.git"},
		{URL: "ssh://reader@forge.test:2222/widget"},
		{URL: "ssh://reader@forge.test:2223/widget.git"},
		{URL: "reader@forge.test:widget.git"},
		{URL: "ssh://reader@forge.test/widget.git"},
		{URL: "ssh://another@forge.test/widget.git"},
	}
	raw, err := json.Marshal(refs)
	if err != nil {
		t.Fatal(err)
	}
	ws := db.Workspace{ID: parseUUID(testWorkspaceID), Repos: raw}
	conns := []db.VcsConnection{{Provider: "gitlab", InstanceUrl: "https://forge.test", BoardTokenEncrypted: "stub"}}
	sources, err := repositorySources(ws, conns, nil, true)
	if err != nil || len(sources) != 4 {
		t.Fatalf("got %d sources, want four distinct SSH locations: %v", len(sources), err)
	}
	for _, s := range sources {
		if s.Name != "widget" || s.Provider != "ssh" || s.Status != "unconfigured" ||
			s.base != "" || s.boardTokenCiphertext != "" || s.relayConnection != nil || s.personalConnection != nil {
			t.Errorf("standalone repository inherited host access: %+v", s)
		}
	}
	for _, bad := range []string{
		"https://forge.test/widget.git", "ssh://user:secret@forge.test/widget.git",
		"ssh://forge.test:65536/widget", "ssh://forge.test:0/widget", "ssh://forge.test/.git",
		"ssh://forge.test/..", "ssh://forge.test/a%2fb", "ssh://forge.test/-x", "ssh://forge.test/dir?x=1",
		"ssh://-bad/widget", "ssh://forge.test/project#", "ssh://forge.test/project#ref", "ssh://forge.test/foo\\bar", "file:///repo.git", "/srv/repo.git",
	} {
		if _, ok := repositoryURL(bad); ok {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestSSHActivityAccessAndContributions(t *testing.T) {
	h := &Handler{Queries: testHandler.Queries, DB: testHandler.DB, SSHActivityDir: t.TempDir(), ActivityHistoryCache: NewActivityHistoryCache(8)}
	repos := `[{"url":"ssh://reader@forge.test:2222/widget.git"}]`
	ws := dbfx.Workspace(t, "SSH activity", "ssh-activity", testutil.Cols{"repos": repos})
	owner := dbfx.User(t, "Sample Author", "ssh-author@example.invalid")
	guest := dbfx.User(t, "Guest", "ssh-guest@example.invalid")
	dbfx.Member(t, ws, owner, "member")
	dbfx.Member(t, ws, guest, "guest")
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(h.Queries, "id"))
		h.RegisterRepositoryActivity(r)
	})
	get := func(user, path string, status int) map[string]any {
		t.Helper()
		req := newRequest("GET", "/api/workspaces/"+ws+"/repository-activity"+path, nil)
		req.Header.Set("X-User-ID", user)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		var body map[string]any
		if w.Code != status || json.Unmarshal(w.Body.Bytes(), &body) != nil || strings.Contains(w.Body.String(), "reader@") {
			t.Fatalf("%s: got %d %s, want %d", path, w.Code, w.Body.String(), status)
		}
		return body
	}
	ref := get(owner, "", 200)["repositories"].([]any)[0].(map[string]any)
	id := ref["id"].(string)
	if ref["status"] != "unconfigured" {
		t.Fatal(ref)
	}
	get(owner, "/"+id, 403)
	path := filepath.Join(h.SSHActivityDir, id+".json")
	since := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	until := since.Add(24 * time.Hour)
	sha := strings.Repeat("a", 40)
	commit := repoactivity.Commit{SHA: sha, Author: "Sample Author", Subject: "Example", CommittedAt: since, Attribution: "unattributed", Additions: new(4), Deletions: new(1)}
	next := commit
	next.SHA, next.CommittedAt = strings.Repeat("b", 40), until
	report := repoactivity.SSHReport{RepositoryID: id, GeneratedAt: time.Now(), Commits: []repoactivity.Commit{commit, next}}
	publish := func() {
		t.Helper()
		data, err := json.Marshal(report)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	publish()
	get(guest, "/"+id, 403)
	get(owner, "/"+id+"?command=log", 400)
	get(owner, "/"+id+"/commits/"+strings.Repeat("d", 40), 404)
	detail := get(owner, "/"+id+"/commits/"+sha, 200)
	if detail["partial"] != true || len(detail["files"].([]any)) != 0 {
		t.Fatal(detail)
	}
	query := "/" + id + "?since=2026-01-02T00:00:00Z&until=2026-01-03T00:00:00Z&include_open=true"
	check := func(added int) {
		t.Helper()
		view := get(owner, query, 200)
		summary := view["summary"].(map[string]any)
		if summary["commits"] != float64(1) || summary["commit_additions"] != float64(added) || summary["commit_deletions"] != float64(1) {
			t.Fatal(summary)
		}
		member := db.Member{WorkspaceID: parseUUID(ws), UserID: parseUUID(owner), Role: "member"}
		totals, status, connected, answered, _ := h.listWorkloadCode(t.Context(), newRequest("GET", "/", nil), member.WorkspaceID, member, since, until)
		if status != WorkloadCodeOK || connected != 1 || answered != 1 || totals[owner] == nil || totals[owner].commits != 1 || totals[owner].additions != int64(added) {
			t.Fatalf("workload: %s %d/%d %+v", status, answered, connected, totals[owner])
		}
	}
	check(4)
	report.Commits[0].Additions = new(8)
	publish()
	check(8)
	report.RepositoryID = strings.Repeat("f", 32)
	publish()
	get(owner, query, 403)
	report.RepositoryID, report.GeneratedAt = id, time.Now().Add(-16*time.Minute)
	publish()
	get(owner, query, 403)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	get(owner, query, 403)
}
