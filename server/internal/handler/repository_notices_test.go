package handler

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

type watchHost struct {
	*httptest.Server
	mu       sync.Mutex
	branches []string
	status   map[string]int
	oldest   time.Time
}

func (h *watchHost) requested() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.branches)
}

// newWatchHost is a Gitea-like host. Every readable branch contains sha, and a
// branch listed in status answers with that code instead.
func newWatchHost(t *testing.T, sha string, status map[string]int) *watchHost {
	t.Helper()
	h := &watchHost{status: status}
	h.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/repos/org/repo/pulls":
			fmt.Fprint(w, "[]")
		case "/api/v1/repos/org/repo/commits":
			branch := r.URL.Query().Get("sha")
			since, _ := time.Parse(time.RFC3339Nano, r.URL.Query().Get("since"))
			h.mu.Lock()
			h.branches = append(h.branches, branch)
			h.oldest = since
			h.mu.Unlock()
			if code := h.status[branch]; code != 0 {
				w.WriteHeader(code)
				return
			}
			when := time.Now().UTC().Format(time.RFC3339)
			_ = json.NewEncoder(w).Encode([]map[string]any{{"sha": sha, "commit": map[string]any{
				"message": "change", "author": map[string]any{"name": "a", "date": when}, "committer": map[string]any{"name": "a", "date": when},
			}}})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(h.Close)
	return h
}

type watchFixture struct {
	snoozeFixture
	h      *Handler
	host   *watchHost
	repo   string
	member string
	user   string
	task   string
}

func newWatchFixture(t *testing.T, host *watchHost, branches string) watchFixture {
	t.Helper()
	f := watchFixture{snoozeFixture: newSnoozeFixture(t), host: host}
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	token, err := box.Seal([]byte("fixture-board-token"))
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Exec(t, `UPDATE workspace SET repos=$2::jsonb WHERE id=$1`, f.workspaceID, fmt.Sprintf(`[{"url":%q}]`, host.URL+"/org/repo"))
	dbfx.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": f.workspaceID, "provider": "gitea", "instance_url": host.URL,
		"auth_mode": "personal", "access_token_encrypted": "", "webhook_secret_encrypted": "fixture", "account_login": "",
		"board_token_encrypted": base64.StdEncoding.EncodeToString(token), "board_account_login": "reader",
	})
	f.h = &Handler{DB: testPool, TxStarter: testPool, Queries: testHandler.Queries, VCSSecretBox: box, cfg: Config{VCSIntegrationEnabled: true}}
	sources, err := f.h.workspaceActivitySources(t.Context(), parseUUID(f.workspaceID))
	if err != nil || len(sources) != 1 {
		t.Fatal(err, sources)
	}
	f.repo = sources[0].ID
	f.user = dbfx.User(t, "Watcher", uuid.NewString()+"@example.test")
	f.member = dbfx.Member(t, f.workspaceID, f.user, "member")
	dbfx.Cleanup(t, `DELETE FROM repository_watch WHERE workspace_id=$1`, f.workspaceID)
	dbfx.Exec(t, `INSERT INTO repository_watch(workspace_id,repository_id,member_id,preference,branches,updated_at,checked_at)
 VALUES($1,$2,$3,'on',string_to_array($4,','),now()-interval '10 days',now()-interval '10 days')`, f.workspaceID, f.repo, f.member, branches)
	cols := testutil.Cols{"workspace_id": f.workspaceID}
	runtime := dbfx.Runtime(t, "Watch runtime", cols)
	agent := dbfx.Agent(t, "Watch agent", runtime, cols)
	f.task = dbfx.Task(t, agent, testutil.Cols{"issue_id": f.issueID, "started_at": testutil.Raw("now()-interval '9 days'"), "status": "running", "runtime_id": runtime})
	return f
}

func (f watchFixture) push(t *testing.T, seq int, line string) {
	t.Helper()
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": f.task, "seq": seq, "type": "tool_result", "output": "To " + f.host.URL + "/org/repo\n" + line})
}

func (f watchFixture) poll(t *testing.T) error {
	t.Helper()
	return f.h.pollWorkspaceWatches(t.Context(), parseUUID(f.workspaceID), []watchJob{{f.repo, time.Now().Add(-10 * 24 * time.Hour)}})
}

func (f watchFixture) delivered(t *testing.T) []string {
	t.Helper()
	var out []string
	if err := testPool.QueryRow(t.Context(), `SELECT coalesce(array_agg(details->>'branch' ORDER BY details->>'branch'),'{}') FROM inbox_item
 WHERE workspace_id=$1 AND type='repository_changed' AND recipient_id=$2`, f.workspaceID, f.user).Scan(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

func (f watchFixture) checkedRecently(t *testing.T) bool {
	t.Helper()
	var ok bool
	if err := testPool.QueryRow(t.Context(), `SELECT checked_at > now()-interval '1 minute' FROM repository_watch WHERE workspace_id=$1`, f.workspaceID).Scan(&ok); err != nil {
		t.Fatal(err)
	}
	return ok
}

func TestRepositoryWatchSurvivesUnreadableBranch(t *testing.T) {
	sha := strings.Repeat("a", 40)
	host := newWatchHost(t, sha, map[string]int{"agent/gone": http.StatusNotFound})
	f := newWatchFixture(t, host, "*")
	f.push(t, 1, "   0000000..1111111  agent/gone -> agent/gone")
	f.push(t, 2, "   0000000..aaaaaaa  main -> main")
	if err := f.poll(t); err != nil {
		t.Fatal(err)
	}
	if got := f.delivered(t); !slices.Equal(got, []string{"main"}) || !f.checkedRecently(t) {
		t.Fatalf("delivered %v, checkpoint moved: %v", got, f.checkedRecently(t))
	}
	// Ten days without a checkpoint must not reach back ten days.
	if age := time.Since(host.oldest); age > 49*time.Hour {
		t.Fatalf("commit window reached back %s", age)
	}
}

func TestRepositoryWatchReadsOnlyFollowedBranches(t *testing.T) {
	host := newWatchHost(t, strings.Repeat("a", 40), map[string]int{"agent/x": http.StatusInternalServerError})
	f := newWatchFixture(t, host, "main,release")
	f.push(t, 1, "   0000000..1111111  agent/x -> agent/x")
	f.push(t, 2, "   0000000..aaaaaaa  main -> main")
	if err := f.poll(t); err != nil {
		t.Fatal(err)
	}
	if got := host.requested(); !slices.Equal(got, []string{"main"}) {
		t.Fatalf("requested %v", got)
	}
	if got := f.delivered(t); !slices.Equal(got, []string{"main"}) {
		t.Fatalf("delivered %v", got)
	}
}

func TestRepositoryWatchKeepsOtherFailures(t *testing.T) {
	host := newWatchHost(t, strings.Repeat("a", 40), map[string]int{"main": http.StatusForbidden})
	f := newWatchFixture(t, host, "main")
	f.push(t, 1, "   0000000..aaaaaaa  main -> main")
	if err := f.poll(t); !errors.Is(err, repoactivity.ErrDenied) {
		t.Fatalf("denied branch: %v", err)
	}
	if f.checkedRecently(t) {
		t.Fatal("a denied read moved the checkpoint")
	}
	// Without a branch name, not found means the repository is unreadable.
	now := time.Now().UTC()
	client := repoactivity.Client{Provider: "gitlab", ReadProject: func(_ context.Context, _ string) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusNotFound, Body: http.NoBody}, nil
	}}
	pushes := watchPushes("To "+host.URL+"/org/repo\n0000000..aaaaaaa main -> main", parseUUID(f.issueID), now)
	sources, err := f.h.workspaceActivitySources(t.Context(), parseUUID(f.workspaceID))
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.h.confirmedChanges(t.Context(), parseUUID(f.workspaceID), sources[0], client, pushes, []string{"main"}, now.Add(-time.Minute), now.Add(time.Second))
	if !errors.Is(err, repoactivity.ErrMissing) {
		t.Fatalf("unreadable repository: %v", err)
	}
}

func TestReportedPushesSelectRecentRuns(t *testing.T) {
	f := newSnoozeFixture(t)
	cols := testutil.Cols{"workspace_id": f.workspaceID}
	runtime := dbfx.Runtime(t, "Push runtime", cols)
	agent := dbfx.Agent(t, "Push agent", runtime, cols)
	for branch, run := range map[string]testutil.Cols{
		"running":  {"status": "running"},
		"finished": {"status": "completed", "completed_at": testutil.Raw("now()-interval '20 minutes'")},
		"undated":  {"status": "failed"},
		"old":      {"status": "completed", "completed_at": testutil.Raw("now()-interval '3 days'")},
	} {
		run["issue_id"], run["runtime_id"], run["started_at"] = f.issueID, runtime, testutil.Raw("now()-interval '4 days'")
		task := dbfx.Task(t, agent, run)
		dbfx.Insert(t, "task_message", testutil.Cols{"task_id": task, "seq": 1, "type": "tool_result", "output": "To https://git.example.test/org/repo\n0000000..1111111 HEAD -> " + branch})
		dbfx.Insert(t, "task_message", testutil.Cols{"task_id": task, "seq": 2, "type": "tool_result", "created_at": testutil.Raw("now()-interval '1 day'"),
			"output": "To https://git.example.test/org/repo\n0000000..1111111 HEAD -> before-window"})
	}
	now := time.Now().UTC()
	pushes, err := testHandler.reportedPushes(t.Context(), parseUUID(f.workspaceID), now.Add(-12*time.Minute), now.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range pushes {
		got = append(got, p.branch)
	}
	slices.Sort(got)
	if !slices.Equal(got, []string{"finished", "running", "undated"}) {
		t.Fatalf("pushes from %v", got)
	}
}

func TestWatchPushLines(t *testing.T) {
	const remote = "To https://git.example.test/org/repo\n"
	for _, tc := range []struct{ name, output, want string }{
		{"fast-forward", remote + "   0000000..1111111  main -> main", "1111111 main"},
		{"forced", remote + " + 0000000...2222222 agent/x -> agent/x (forced update)", "2222222 agent/x"},
		{"forced, translated note", remote + " + 0000000...2222222 agent/x -> agent/x (强制更新)", "2222222 agent/x"},
		{"new branch has no commit", remote + " * [new branch]      agent/x -> agent/x", ""},
		{"rejected", remote + " ! [rejected]        main -> main (non-fast-forward)", ""},
		{"three dots without the flag", remote + "   0000000...2222222 main -> main", ""},
		{"note on a plain update", remote + "   0000000..2222222  main -> main (note)", ""},
		{"fetched after a push", remote + "From https://git.example.test/org/repo\n + 0000000...2222222 main -> origin/main (forced update)", ""},
		{"no remote", " + 0000000...2222222 main -> main (forced update)", ""},
	} {
		got := ""
		for _, p := range watchPushes(tc.output, parseUUID(uuid.NewString()), time.Now()) {
			got += p.tip + " " + p.branch
		}
		if got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestRepositoryWatchForcedPushDelivers(t *testing.T) {
	host := newWatchHost(t, strings.Repeat("a", 40), nil)
	f := newWatchFixture(t, host, "main")
	f.push(t, 1, " + 0000000...aaaaaaa main -> main (forced update)")
	if err := f.poll(t); err != nil {
		t.Fatal(err)
	}
	if got := f.delivered(t); !slices.Equal(got, []string{"main"}) {
		t.Fatalf("delivered %v", got)
	}
}
