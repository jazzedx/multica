package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/pullrequest"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestGitLabSquadRetryCreatesAndReadsForkMR(t *testing.T) {
	if testPool == nil {
		t.Skip("database required")
	}
	const origin = "https://tasks.example.test"
	for k, v := range map[string]string{"APP_ENV": "production", "FRONTEND_ORIGIN": origin, "MULTICA_DEV_VERIFICATION_CODE": "", "JWT_SECRET": strings.Repeat("s", 32), "SMTP_HOST": "smtp.example.test", "MULTICA_POISSON_ACCOUNT_KEY": strings.Repeat("ab", 32), "MULTICA_POISSON_ACCOUNT_KEY_FILE": ""} {
		t.Setenv(k, v)
	}
	var writes atomic.Int32
	var revoke atomic.Bool
	var project atomic.Value
	const mr = `{"iid":17,"state":"opened","target_project_id":7,"source_project_id":8}`
	git := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-member" {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.EscapedPath() {
		case "GET /api/v4/projects":
			io.WriteString(w, `[{"id":9,"path_with_namespace":"other/app"},{"id":7,"path_with_namespace":"team/sub/app"}]`)
		case "GET /api/v4/projects/7":
			if revoke.Swap(false) {
				if _, err := testPool.Exec(r.Context(), "DELETE FROM project_resource WHERE project_id=$1", project.Load()); err != nil {
					t.Error(err)
				}
			}
			io.WriteString(w, `{"id":7,"path_with_namespace":"team/sub/app"}`)
		case "GET /api/v4/projects/8":
			io.WriteString(w, `{"id":8,"path_with_namespace":"alice/app"}`)
		case "GET /api/v4/projects/9":
			io.WriteString(w, `{"id":9,"path_with_namespace":"other/app"}`)
		case "GET /api/v4/projects/7/merge_requests":
			io.WriteString(w, "[]")
		case "POST /api/v4/projects/8/merge_requests":
			writes.Add(1)
			var b struct {
				Target int `json:"target_project_id"`
			}
			if json.NewDecoder(r.Body).Decode(&b) != nil || b.Target != 7 {
				w.WriteHeader(400)
				return
			}
			w.WriteHeader(201)
			io.WriteString(w, mr)
		case "GET /api/v4/projects/7/merge_requests/17":
			io.WriteString(w, mr)
		default:
			w.WriteHeader(404)
		}
	}))
	defer git.Close()
	ws := dbfx.Workspace(t, "Task GitLab", "task-gitlab-"+uuid.NewString(), testutil.Cols{"repos": `[{"url":"` + git.URL + `/team/sub/app.git"},{"url":"` + git.URL + `/alice/app.git"}]`})
	user := dbfx.User(t, "Member", "task-git-"+uuid.NewString()+"@example.test")
	f := testutil.New(testPool, ws, user)
	f.Member(t, ws, user, "owner")
	runtime := f.Runtime(t, "client")
	agent := f.Agent(t, "leader", runtime)
	squad := f.Squad(t, "delivery", agent)
	project.Store(f.Project(t, "delivery"))
	for i, name := range []string{"team/sub/app", "alice/app"} {
		f.Insert(t, "project_resource", testutil.Cols{"project_id": project.Load(), "workspace_id": ws, "resource_type": "github_repo", "position": i, "resource_ref": `{"url":"` + git.URL + "/" + name + `.git"}`})
	}
	issue := f.Issue(t, "deliver", testutil.Cols{"project_id": project.Load(), "assignee_type": "squad", "assignee_id": squad})
	comment := f.Comment(t, issue, "deliver")
	cols := testutil.Cols{"issue_id": issue, "runtime_id": runtime, "status": "running", "dispatched_at": testutil.Raw("now()"), "originator_user_id": user, "accountable_user_id": user, "initiator_user_id": user, "originator_source": "direct_human", "trigger_evidence_kind": "comment", "trigger_evidence_ref_id": comment, "trigger_comment_id": comment, "squad_id": squad, "is_leader_task": true}
	first := f.Task(t, agent, cols)
	cols["retry_of_task_id"], cols["parent_task_id"], cols["attempt"] = first, first, 2
	id := f.Task(t, agent, cols)
	f.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "provider": "gitlab", "instance_url": git.URL, "auth_mode": "personal", "access_token_encrypted": "", "webhook_secret_encrypted": "fixture", "account_login": ""})
	f.Cleanup(t, "DELETE FROM user_code_host_token WHERE user_id=$1", user)
	h := Handler{DB: testPool, Queries: testHandler.Queries, PoissonAccounts: poissonaccount.FromEnv(testPool, origin, origin)}
	if h.PoissonAccounts == nil {
		t.Fatal("missing account store")
	}
	if err := h.PoissonAccounts.SetCodeHostToken(t.Context(), user, vcs.NormalizeInstanceURL(git.URL), "gitlab", "alice", "fixture-member"); err != nil {
		t.Fatal(err)
	}
	call := func(method, path string, target, want int) {
		t.Helper()
		body := map[string]any{"method": method, "path": path}
		if target != 0 {
			body["body"] = map[string]any{"source_branch": "feature", "target_branch": "dev", "title": "example", "target_project_id": target}
		}
		r := newRequestAs(user, "POST", "/api/workspaces/"+ws+"/vcs/api", body)
		r.Header.Set("X-Workspace-ID", ws)
		r.Header.Set("X-Actor-Source", "task_token")
		r.Header.Set("X-Task-ID", id)
		r.Header.Set("X-Agent-ID", agent)
		route := chi.NewRouteContext()
		route.URLParams.Add("id", ws)
		ctx := middleware.WithTaskRun(context.WithValue(r.Context(), chi.RouteCtxKey, route), middleware.TaskRun{OriginatorID: parseUUID(user)})
		w := httptest.NewRecorder()
		h.CodeHostAPI(w, r.WithContext(ctx))
		var result pullrequest.APIResult
		if want == 403 && w.Code == 403 {
			return
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Status != want {
			t.Fatalf("%s %s got %d %s", method, path, w.Code, w.Body.String())
		}
	}
	call("GET", "projects/team%2Fsub%2Fapp/merge_requests?state=opened", 0, 200)
	call("POST", "projects/8/merge_requests", 9, 403)
	call("POST", "projects/9/merge_requests", 7, 403)
	call("GET", "projects/7/variables", 0, 403)
	call("POST", "projects/8/merge_requests", 7, 201)
	call("GET", "projects/7/merge_requests/17", 0, 200)
	// The workspace still lists both repositories. Removing the project
	// registrations during lookup must prevent the write.
	revoke.Store(true)
	call("POST", "projects/8/merge_requests", 7, 403)
	if revoke.Load() {
		t.Fatal("target lookup did not run")
	}
	f.Exec(t, "UPDATE issue SET assignee_id=NULL,assignee_type=NULL WHERE id=$1", issue)
	call("POST", "projects/8/merge_requests", 7, 403)
	if writes.Load() != 1 {
		t.Fatalf("expected one write, got %d", writes.Load())
	}
}
