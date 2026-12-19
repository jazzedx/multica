package handler

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestRepositoryActivityArchivedContributions(t *testing.T) {
	ctx := t.Context()
	repo := repoactivity.Key(uuid.NewString())
	ws := parseUUID(testWorkspaceID)
	member := db.Member{UserID: parseUUID(testUserID)}
	h := &Handler{DB: testPool, Queries: testHandler.Queries}
	dbfx.Cleanup(t, `DELETE FROM repository_activity_history WHERE repository_id=$1`, repo)
	dbfx.Cleanup(t, `DELETE FROM repository_upstream WHERE repository_id=$1`, repo)
	dbfx.Exec(t, `INSERT INTO repository_upstream(workspace_id,repository_id,commit_shas) VALUES ($1,$2,$3)`, ws, repo, []string{fmt.Sprintf("%040x", 3), fmt.Sprintf("%040x", 50)})
	since := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	a := activityQuery{since: since, until: since.Add(24 * time.Hour), size: 20, page: 1}
	total := 133
	var calls atomic.Int32
	denied := false
	c := repoactivity.Client{Provider: "gitea", ReadProject: func(_ context.Context, path string) (*http.Response, error) {
		if strings.HasPrefix(path, "/pulls?") {
			return activityReply(200, "[]"), nil
		}
		calls.Add(1)
		if denied {
			return activityReply(403, "{}"), nil
		}
		u, _ := url.Parse(path)
		page, _ := strconv.Atoi(u.Query().Get("page"))
		var rows []string
		for n := total - (page-1)*25; n > 0 && len(rows) < 25; n-- {
			rows = append(rows, fmt.Sprintf(`{"sha":"%040x","parents":[{"sha":"%040x"}],"commit":{"author":{"name":"Contributor"},"committer":{"date":"2025-01-01T12:00:00Z"}},"stats":{"additions":2,"deletions":1}}`, n, n-1))
		}
		return activityReply(200, "["+strings.Join(rows, ",")+"]"), nil
	}}
	check := func(pages int32) {
		t.Helper()
		calls.Store(0)
		view, err := h.activityView(ctx, ws, member, repo, c, a)
		if err != nil {
			t.Fatal(err)
		}
		sum := view["summary"].(activityCounts)
		people := view["contributors"].([]*activityContributor)
		if calls.Load() != pages || sum.Commits != total || sum.UpstreamCommits != 2 || len(people) != 1 || people[0].UpstreamCommits != 2 || people[0].Commits != total || view["partial"] != false || len(view["commits"].([]repoactivity.Commit)) != 20 {
			t.Fatalf("pages=%d want %d summary=%+v people=%+v", calls.Load(), pages, sum, people)
		}
	}
	check(6)
	check(1)
	total++
	check(1)
	other := activityArchive{db: testPool, ws: ws, member: parseUUID(uuid.NewString()), repo: repo}
	if window, err := other.Load(ctx); err == nil || len(window.Rows) != 0 {
		t.Fatal("cached another member's history")
	}
	denied = true
	if _, err := h.activityView(ctx, ws, member, repo, c, a); err != repoactivity.ErrDenied {
		t.Fatalf("cached access survived denial: %v", err)
	}
	denied = false
	total = 113
	check(5)
}

func TestRepositoryActivityKeepsOriginalAuthorWithAgentAttribution(t *testing.T) {
	history := repoactivity.History{Commits: []repoactivity.Commit{
		{Author: "Alex", Attribution: "unattributed"},
		{Author: "Alex", Attribution: "unknown_agent", Upstream: true},
		{Author: "Alex", Attribution: "agent", AgentName: "Helper", AgentID: "helper"},
	}}
	view := activityOverview(history, activityQuery{page: 1, size: 10})
	authors := view["authors"].([]*activityContributor)
	if len(authors) != 1 || authors[0].Name != "Alex" || authors[0].Commits != 3 || authors[0].UpstreamCommits != 1 {
		t.Fatalf("incorrect authorship: %+v", authors)
	}
	if len(view["contributors"].([]*activityContributor)) != 3 {
		t.Fatal("agent attribution lost")
	}
}
