package handler

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// queryLogDB records the text of every read that goes through it.
type queryLogDB struct {
	db.DBTX
	mu      sync.Mutex
	queries []string
}

func (d *queryLogDB) Query(ctx context.Context, sql string, args ...interface{}) (pgx.Rows, error) {
	d.mu.Lock()
	d.queries = append(d.queries, sql)
	d.mu.Unlock()
	return d.DBTX.Query(ctx, sql, args...)
}

func (d *queryLogDB) taskReads() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	n := 0
	for _, sql := range d.queries {
		if strings.Contains(sql, "agent_task_queue") || strings.Contains(sql, "FROM issue ") {
			n++
		}
	}
	return n
}

// code=only returns the figures and status the full report has for the same
// window, without running any of the task reads behind the roster.
func TestGetDashboardWorkloadCodeOnly(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	since := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	until := since.AddDate(0, 0, 1)
	stamp := since.Add(time.Hour).Format(time.RFC3339)
	row := func(sha int, author string, add, del int) string {
		return fmt.Sprintf(`{"sha":"%040x","commit":{"author":{"name":%q},"committer":{"date":%q}},"stats":{"additions":%d,"deletions":%d}}`,
			sha, author, stamp, add, del)
	}
	// Code without a task counts. A machine account has no roster row, and an
	// author nobody recognises belongs to nobody.
	commits := "[" + strings.Join([]string{
		row(1, "Code Only Author", 7, 2), row(2, "Code Only Author", 3, 1),
		row(3, "Code Only Robot", 100, 100), row(4, "Somebody Else", 50, 50),
	}, ",") + "]"
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/commits") {
			fmt.Fprint(w, commits)
			return
		}
		fmt.Fprint(w, "[]")
	}))
	defer host.Close()

	ws := dbfx.Workspace(t, "Code only", "code-only-"+uuid.NewString(), testutil.Cols{
		"repos": fmt.Sprintf(`[{"url":%q}]`, host.URL+"/org/repo"),
	})
	author := dbfx.User(t, "Code Only Author", "code-only-"+uuid.NewString()+"@example.test")
	robot := dbfx.User(t, "Code Only Robot", "code-only-robot-"+uuid.NewString()+"@example.test")
	dbfx.Exec(t, `UPDATE "user" SET kind = 'service' WHERE id = $1`, robot)
	dbfx.Member(t, ws, author, "member")
	dbfx.Member(t, ws, robot, "member")
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := box.Seal([]byte("board"))
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": ws, "provider": "gitea", "instance_url": host.URL,
		"auth_mode": "personal", "access_token_encrypted": "",
		"webhook_secret_encrypted": "fixture", "account_login": "",
		"board_token_encrypted": base64.StdEncoding.EncodeToString(sealed), "board_account_login": "board-reader",
	})

	log := &queryLogDB{DBTX: testPool}
	h := &Handler{DB: testPool, Queries: db.New(log), VCSSecretBox: box, cfg: Config{VCSIntegrationEnabled: true}, ActivityHistoryCache: NewActivityHistoryCache(1)}
	// The repository snapshot also classifies commit origins. Warm its
	// independent evidence cache so we can detect any workload task reads.
	start, end := activityCacheWindow(since, until, time.UTC)
	if _, err := h.cachedOriginEvidence(t.Context(), parseUUID(ws), start, end); err != nil {
		t.Fatal(err)
	}
	h.DB = log
	request := func(mode string) *http.Request {
		q := url.Values{"from": {since.Format(time.RFC3339)}, "to": {until.Format(time.RFC3339)}, "tz": {"UTC"}}
		if mode != "" {
			q.Set("code", mode)
		}
		req := asUser(newRequest(http.MethodGet, "/api/dashboard/workload?"+q.Encode(), nil), author)
		req.Header.Set("X-Workspace-ID", ws)
		return req
	}

	only := testutil.Decode[DashboardWorkloadCodeResponse](t, h.GetDashboardWorkload, request("only"), http.StatusOK)
	if n := log.taskReads(); n != 0 {
		t.Fatalf("code=only ran %d task reads: %v", n, log.queries)
	}
	want := []DashboardWorkloadCodeRow{{UserID: author, Commits: 2, CodeAdditions: 10, CodeDeletions: 3, CodeRepos: 1}}
	if !slices.Equal(only.Code, want) {
		t.Fatalf("code rows = %+v, want %+v", only.Code, want)
	}

	full := testutil.Decode[DashboardWorkloadResponse](t, h.GetDashboardWorkload, request(""), http.StatusOK)
	if log.taskReads() == 0 {
		t.Fatal("the full report ran no task read; the check above proves nothing")
	}
	if only.From != full.From || only.To != full.To || only.CodeStatus != full.CodeStatus || only.CodeStatus != WorkloadCodeOK ||
		only.CodeReposConnected != full.CodeReposConnected || only.CodeReposRead != full.CodeReposRead {
		t.Fatalf("code=only %+v disagrees with the full report %s..%s %s %d/%d", only,
			full.From, full.To, full.CodeStatus, full.CodeReposRead, full.CodeReposConnected)
	}
	var rows []DashboardWorkloadCodeRow
	for _, p := range full.People {
		if p.Commits+p.CodeMerges+p.CodeAdditions+p.CodeDeletions+p.CodeRepos > 0 {
			rows = append(rows, DashboardWorkloadCodeRow{UserID: p.UserID, Commits: p.Commits, CodeMerges: p.CodeMerges,
				CodeAdditions: p.CodeAdditions, CodeDeletions: p.CodeDeletions, CodeRepos: p.CodeRepos})
		}
	}
	if !slices.Equal(only.Code, rows) {
		t.Fatalf("code=only rows %+v, full report rows %+v", only.Code, rows)
	}
}

// A project view has no code figures, with or without the roster around them.
func TestGetDashboardWorkloadCodeOnlyUnderProjectFilter(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	project := newDeliveryProject(t, "workload code-only scope", nil, "workspace")
	got := testutil.Decode[DashboardWorkloadCodeResponse](t, testHandler.GetDashboardWorkload,
		newRequest(http.MethodGet, "/api/dashboard/workload?tz=UTC&days=7&code=only&project_id="+project, nil), http.StatusOK)
	if got.CodeStatus != WorkloadCodeNone || got.Code == nil || len(got.Code) != 0 {
		t.Fatalf("project-scoped code = %+v", got)
	}
}
