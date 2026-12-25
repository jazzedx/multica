package handler

import (
	"context"
	"encoding/json"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	"github.com/multica-ai/multica/server/internal/testutil"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRepositoryWatchDelivery(t *testing.T) {
	f := newSnoozeFixture(t)
	ctx := t.Context()
	ws := parseUUID(f.workspaceID)
	uid := dbfx.User(t, "Repo owner", uuid.NewString()+"@example.test")
	mid := dbfx.Member(t, f.workspaceID, uid, "member")
	guest := dbfx.User(t, "Guest", uuid.NewString()+"@example.test")
	guestID := dbfx.Member(t, f.workspaceID, guest, "guest")
	dbfx.Cleanup(t, `DELETE FROM repository_watch WHERE workspace_id=$1`, f.workspaceID)
	dbfx.Exec(t, `UPDATE workspace SET repos='[{"url":"ssh://git@source.example.test:2200/demo.git"}]' WHERE id=$1`, f.workspaceID)
	h := &Handler{DB: testHandler.DB, TxStarter: testPool, Queries: testHandler.Queries}
	h.SSHActivityDir = t.TempDir()
	sources, err := h.workspaceActivitySources(ctx, ws)
	if err != nil || len(sources) != 1 {
		t.Fatal(err, sources)
	}
	id := sources[0].ID
	sha := strings.Repeat("1", 40)
	n := 1
	now := time.Now().UTC()
	report, err := json.Marshal(repoactivity.SSHReport{RepositoryID: id, GeneratedAt: now, Commits: []repoactivity.Commit{
		{SHA: sha, Attribution: "unattributed", CommittedAt: now, Additions: &n, Deletions: &n},
		{SHA: strings.Repeat("2", 40), Attribution: "unattributed", CommittedAt: now, Additions: &n, Deletions: &n},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(h.SSHActivityDir, id+".json"), report, 0600); err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(h.Queries, "id"))
		h.RegisterRepositoryActivity(r)
	})
	call := func(user string, body map[string]any, code int) watchOptions {
		t.Helper()
		method := http.MethodGet
		if body != nil {
			method = http.MethodPut
		}
		req := newRequest(method, "/api/workspaces/"+f.workspaceID+"/repository-activity/"+id+"/watch", body)
		req.Header.Set("X-Workspace-ID", f.workspaceID)
		req.Header.Set("X-User-ID", user)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("%s got %d, want %d: %s", method, w.Code, code, w.Body.String())
		}
		var result watchOptions
		if w.Code == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
		}
		return result
	}
	if out := call(testUserID, nil, 200); !out.CanManage || !out.Available {
		t.Fatalf("admin options %+v", out)
	}
	call(guest, nil, 403)
	owners := map[string]any{"owners": []string{mid}, "previous_owners": []string{}, "preference": "auto", "branches": []string{"main"}}
	call(uid, owners, 403)
	call(testUserID, owners, 204)
	call(testUserID, owners, 409)
	owners["previous_owners"] = []string{mid}
	owners["owners"] = []string{guestID}
	call(testUserID, owners, 400)
	if out := call(uid, nil, 200); out.CanManage || !out.IsOwner || out.Email || out.Lark {
		t.Fatalf("member options %+v", out)
	}
	call(uid, map[string]any{"preference": "on", "branches": []string{"../main"}}, 400)
	call(uid, map[string]any{"preference": "auto", "branches": []string{"main"}}, 204)
	cols := testutil.Cols{"workspace_id": f.workspaceID}
	runtime := dbfx.Runtime(t, "Repository runtime", cols)
	agent := dbfx.Agent(t, "Repository agent", runtime, cols)
	task := dbfx.Task(t, agent, testutil.Cols{"issue_id": f.issueID, "started_at": testutil.Raw("now()"), "status": "running", "runtime_id": runtime})
	for i, line := range []string{
		"To ssh://git@source.example.test:2200/other.git\n  0000000..1111111 HEAD -> main",
		"To ssh://git@source.example.test:2200/demo.git\n  0000000..3333333 HEAD -> main",
		"To ssh://git@source.example.test:2200/demo.git\n  0000000..1111111 HEAD -> branch",
		"To ssh://git@source.example.test:2200/demo.git\n  0000000..1111111 HEAD -> main",
		"To ssh://git@source.example.test:2200/demo.git\n  1111111..2222222 HEAD -> main",
	} {
		dbfx.Insert(t, "task_message", testutil.Cols{"task_id": task, "seq": i + 1, "type": "tool_result", "output": line})
	}
	poll := func() {
		t.Helper()
		if err := h.pollWorkspaceWatches(ctx, ws, []watchJob{{id, now.Add(-time.Minute)}}); err != nil {
			t.Fatal(err)
		}
	}
	poll()
	poll()
	var count int
	var commits string
	err = testPool.QueryRow(ctx, `SELECT count(*),coalesce(max(details->>'commits'),'') FROM inbox_item
 WHERE workspace_id=$1 AND issue_id=$2 AND type='repository_changed' AND recipient_id=$3 AND details->>'branch'='main'`, ws, f.issueID, uid).Scan(&count, &commits)
	if err != nil || count != 1 || commits != sha+","+strings.Repeat("2", 40) {
		t.Fatal("delivery", count, commits, err)
	}
	call(uid, map[string]any{"preference": "off", "branches": []string{"*"}}, 204)
	if err := h.sendRepositoryChanges(ctx, ws, sources[0], []repositoryChange{{parseUUID(f.issueID), time.Now(), "main", strings.Repeat("4", 40)}}, time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	err = testPool.QueryRow(ctx, "SELECT count(*) FROM inbox_item WHERE workspace_id=$1 AND type='repository_changed'", ws).Scan(&count)
	if err != nil || count != 1 {
		t.Fatalf("unexpected notifications: %d, %v", count, err)
	}
}

func TestRepositoryWatchMergesNeedUniqueTaskBranch(t *testing.T) {
	f := newSnoozeFixture(t)
	cols := testutil.Cols{"workspace_id": f.workspaceID}
	runtime := dbfx.Runtime(t, "Test runtime", cols)
	agent := dbfx.Agent(t, "Merge agent", runtime, cols)
	task := dbfx.Task(t, agent, testutil.Cols{"issue_id": f.issueID, "status": "completed", "runtime_id": runtime})
	branch := "agent/change-" + strings.ReplaceAll(task, "-", "")[20:]
	dbfx.Exec(t, "UPDATE agent_task_queue SET branch_name=$1 WHERE id=$2", branch, task)
	now := time.Now().UTC()
	head := strings.Repeat("4", 40)
	sha := strings.Repeat("5", 40)
	client := repoactivity.Client{Provider: "gitlab", ReadProject: func(_ context.Context, path string) (*http.Response, error) {
		if !strings.HasPrefix(path, "/merge_requests?") {
			t.Fatal(path)
		}
		records := []map[string]any{}
		for i, b := range []string{branch, branch, "agent/shared"} {
			source := 1
			if i == 1 {
				source = 2
			}
			records = append(records, map[string]any{"iid": i + 1, "sha": head, "merge_commit_sha": sha, "source_project_id": source, "target_project_id": 1, "source_branch": b, "target_branch": "release", "merged_at": now})
		}
		data, _ := json.Marshal(records)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(data)))}, nil
	}}
	result, err := testHandler.confirmedChanges(t.Context(), parseUUID(f.workspaceID), repositorySource{}, client, nil, nil, now.Add(-time.Minute), now.Add(time.Second))
	if err != nil || len(result) != 1 || result[0].issue != parseUUID(f.issueID) || result[0].branch != "release" || result[0].sha != sha {
		t.Fatalf("merge verification: %v %v", result, err)
	}
}
