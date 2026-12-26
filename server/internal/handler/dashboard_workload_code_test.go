package handler

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// testCodeAuthorResolver wraps a precomputed owner key map for the tests that
// exercise loadRepositoryCode without a workspace member read.
func testCodeAuthorResolver(owners map[string]string) *codeAuthorResolver {
	r := newCodeAuthorResolver()
	for key, userID := range owners {
		r.owners[key] = userID
		r.names[userID] = userID
	}
	return r
}

// A history cut off at the provider page cap undercounts, so the repository
// must be reported as partial even though it answered.
func TestLoadRepositoryCodeReportsTruncatedHistory(t *testing.T) {
	h := &Handler{ActivityHistoryCache: NewActivityHistoryCache(0)}
	ws := parseUUID(uuid.NewString())
	member := db.Member{UserID: parseUUID(uuid.NewString())}
	source := repositorySource{ID: "repo-1", Name: "repo", Provider: "gitea", Status: "ready", boardToken: "token"}
	since := time.Date(2024, 2, 1, 0, 0, 0, 0, time.UTC)
	until := since.AddDate(0, 0, 30)
	owners := testCodeAuthorResolver(map[string]string{"ada": "user-1"})

	for _, partial := range []bool{false, true} {
		repoID := source.ID
		if partial {
			repoID += "-partial"
		}
		source := source
		source.ID = repoID
		// Prime the cache so the read never reaches a code host.
		window := activityQuery{since: since, until: until}
		if _, err := h.cachedActivity(t.Context(), ws, member, repoID, window, "workload", func() (repoactivity.History, error) {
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

// Two loads within the same minute share one cached sweep instead of keying a
// new entry on the nanosecond the request arrived.
func TestLoadRepositoryCodeSharesSweepWithinMinute(t *testing.T) {
	h := &Handler{ActivityHistoryCache: NewActivityHistoryCache(0)}
	ws := parseUUID(uuid.NewString())
	member := db.Member{UserID: parseUUID(uuid.NewString())}
	source := repositorySource{ID: "repo-minute", Name: "repo", Provider: "gitea", Status: "ready", boardToken: "token"}
	since := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	first := time.Date(2026, 12, 18, 10, 15, 5, 123456789, time.UTC)
	owners := testCodeAuthorResolver(map[string]string{"ada": "user-1"})

	codeSince, codeUntil := workloadCodeWindow(since, first)
	if !codeSince.Equal(since) || !codeUntil.Equal(time.Date(2026, 12, 18, 10, 16, 0, 0, time.UTC)) {
		t.Fatalf("window = %v..%v, want since kept and until rounded up to 10:16", codeSince, codeUntil)
	}
	if _, end := workloadCodeWindow(since, codeUntil); !end.Equal(codeUntil) {
		t.Fatalf("a minute-aligned until moved to %v", end)
	}

	loads := 0
	if _, err := h.cachedActivity(t.Context(), ws, member, source.ID, activityQuery{since: codeSince, until: codeUntil}, "workload",
		func() (repoactivity.History, error) {
			loads++
			return repoactivity.History{Commits: []repoactivity.Commit{{SHA: "a1", Author: "Ada"}}}, nil
		}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	for _, until := range []time.Time{first, first.Add(40 * time.Second)} {
		folded, _, failed := h.loadRepositoryCode(ctx, ws, member, source, since, until, owners)
		if failed || folded["user-1"] == nil {
			t.Fatalf("until %v missed the cached sweep: failed=%v folded=%+v", until, failed, folded)
		}
	}
	if loads != 1 {
		t.Fatalf("sweep loaded %d times, want 1", loads)
	}
}
