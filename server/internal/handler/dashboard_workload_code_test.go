package handler

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A history cut off at the provider page cap undercounts, so the repository
// must be reported as partial even though it answered.
func TestLoadRepositoryCodeReportsTruncatedHistory(t *testing.T) {
	h := &Handler{ActivityHistoryCache: NewActivityHistoryCache(0)}
	ws := parseUUID(uuid.NewString())
	member := db.Member{UserID: parseUUID(uuid.NewString())}
	source := repositorySource{ID: "repo-1", Name: "repo", Provider: "gitea", Status: "ready", boardToken: "token"}
	since := time.Date(2024, 2, 1, 0, 0, 0, 0, time.UTC)
	until := since.AddDate(0, 0, 30)
	owners := map[string]string{"ada": "user-1"}

	for _, partial := range []bool{false, true} {
		repoID := source.ID
		if partial {
			repoID += "-partial"
		}
		source := source
		source.ID = repoID
		// Prime the cache so the read never reaches a code host.
		window := activityQuery{since: since, until: until}
		if _, err := h.cachedActivity(ws, member, repoID, window, "history", func() (repoactivity.History, error) {
			return repoactivity.History{Commits: []repoactivity.Commit{{SHA: "a1", Author: "Ada"}}, Partial: partial}, nil
		}); err != nil {
			t.Fatal(err)
		}
		folded, gotPartial, failed := h.loadRepositoryCode(t.Context(), ws, member, source, since, until, owners)
		if failed || gotPartial != partial {
			t.Fatalf("partial=%v: got partial %v failed %v", partial, gotPartial, failed)
		}
		if row := folded["user-1"]; row == nil || row.commits != 1 {
			t.Fatalf("partial=%v: folded %+v", partial, folded)
		}
	}
}

func TestWorkloadCodeStatus(t *testing.T) {
	cases := []struct {
		connected, ready, answered int
		truncated                  bool
		want                       string
	}{
		{2, 2, 2, false, WorkloadCodeOK},
		{2, 2, 2, true, WorkloadCodePartial},
		{2, 2, 1, false, WorkloadCodePartial},
		{3, 2, 2, false, WorkloadCodePartial},
		{2, 2, 0, false, WorkloadCodeUnavailable},
	}
	for _, tc := range cases {
		if got := workloadCodeStatus(tc.connected, tc.ready, tc.answered, tc.truncated); got != tc.want {
			t.Errorf("%+v: got %s", tc, got)
		}
	}
}
