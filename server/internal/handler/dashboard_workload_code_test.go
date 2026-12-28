package handler

import (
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
		if _, err := h.cachedActivity(t.Context(), ws, member, repoID, window, "history", func() (repoactivity.History, error) {
			return repoactivity.History{Commits: []repoactivity.Commit{{SHA: "a1", Author: "Ada"}}, Partial: partial}, nil
		}); err != nil {
			t.Fatal(err)
		}
		folded, gotPartial, failed, _ := h.loadRepositoryCode(t.Context(), ws, member, source, since, until, owners)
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

// Rolling windows ending "now" are widened to the end of the local day, so
// every page open through the day shares one snapshot key (and one sweep)
// instead of creating a new cache row every minute.
func TestActivityCacheWindowStabilisesRollingWindow(t *testing.T) {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	since := time.Date(2026, 12, 1, 0, 0, 0, 0, loc).UTC()
	first := time.Date(2026, 12, 18, 10, 15, 5, 123456789, time.UTC)
	wantUntil := time.Date(2026, 12, 19, 0, 0, 0, 0, loc).UTC()

	codeSince, codeUntil := activityCacheWindow(since, first, loc)
	if !codeSince.Equal(since) || !codeUntil.Equal(wantUntil) {
		t.Fatalf("window = %v..%v, want since kept and until widened to %v", codeSince, codeUntil, wantUntil)
	}
	if _, end := activityCacheWindow(since, codeUntil, loc); !end.Equal(codeUntil) {
		t.Fatalf("a day-aligned until moved to %v", end)
	}
	// A request at the end of the same local day keys the same snapshot.
	if _, end := activityCacheWindow(since, wantUntil.Add(-time.Second), loc); !end.Equal(codeUntil) {
		t.Fatalf("same-day window ended at %v, want %v", end, codeUntil)
	}
	// A past calendar range (both bounds local midnight) is left untouched.
	nextDay := wantUntil.Add(24 * time.Hour)
	if _, end := activityCacheWindow(since, nextDay, loc); !end.Equal(nextDay) {
		t.Fatalf("calendar range moved to %v", end)
	}
}

// The snapshot clock is the whole hour, and a snapshot observed in an earlier
// hour is due for the hourly observer.
func TestActivitySnapshotHourClock(t *testing.T) {
	at := time.Date(2026, 12, 18, 10, 42, 13, 500, time.UTC)
	if got := activityHourStart(at); !got.Equal(time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("hour start = %v", got)
	}
	snap := activitySnapshot{observedAt: time.Date(2026, 12, 18, 10, 5, 0, 0, time.UTC)}
	if snapshotObserveDue(snap, at) {
		t.Fatal("snapshot observed in the same hour must not be due")
	}
	if !snapshotObserveDue(snap, time.Date(2026, 12, 18, 11, 0, 0, 0, time.UTC)) {
		t.Fatal("snapshot observed in an earlier hour must be due")
	}
}

// The workload board reads the same persistent snapshot the code activity
// page writes, so a second reader costs one row read and reports the cache's
// whole-hour refresh time instead of the time the page opened.
func TestLoadRepositoryCodeServesSnapshotRefreshTime(t *testing.T) {
	ctx := t.Context()
	ws := dbfx.Workspace(t, "Workload Snapshot", "workload-snapshot-"+uuid.NewString())
	user := dbfx.User(t, "Workload Snapshot Reader", "workload-snapshot-"+uuid.NewString()+"@example.test")
	dbfx.Member(t, ws, user, "admin")
	repo := repoactivity.Key(uuid.NewString())
	dbfx.Cleanup(t, `DELETE FROM repository_activity_snapshots WHERE repository_id=$1`, repo)
	loc := time.UTC
	since := time.Date(2026, 12, 1, 0, 0, 0, 0, loc)
	now := time.Date(2026, 12, 18, 10, 42, 13, 0, loc)
	until := time.Date(2026, 12, 19, 0, 0, 0, 0, loc)
	h := &Handler{DB: testPool, Queries: testHandler.Queries, ActivityHistoryCache: NewActivityHistoryCache(0)}
	member := db.Member{UserID: parseUUID(user), WorkspaceID: parseUUID(ws)}
	codeSince, codeUntil := activityCacheWindow(since, now, loc)
	if !codeSince.Equal(since) || !codeUntil.Equal(until) {
		t.Fatalf("window = %v..%v", codeSince, codeUntil)
	}
	saved := activitySnapshot{
		workspace: parseUUID(ws), repository: repo, scope: "ws", kind: "history",
		since: codeSince, until: codeUntil,
		history: repoactivity.History{Commits: []repoactivity.Commit{{SHA: "a1", Author: "Ada", AuthorEmail: "ada@example.test"}}},
		// A row written before the hourly clock: the board still shows its hour.
		refreshedAt: time.Date(2026, 12, 18, 10, 42, 13, 0, loc),
		observedAt:  time.Date(2026, 12, 18, 10, 42, 13, 0, loc),
	}
	if err := h.saveActivitySnapshot(ctx, saved); err != nil {
		t.Fatal(err)
	}
	source := repositorySource{ID: repo, Name: "repo", Provider: "gitea", Status: "ready", boardToken: "token"}
	owners := testCodeAuthorResolver(map[string]string{"ada": "user-1"})
	folded, _, failed, at := h.loadRepositoryCode(ctx, parseUUID(ws), member, source, codeSince, codeUntil, owners)
	if failed || folded["user-1"] == nil || folded["user-1"].commits != 1 {
		t.Fatalf("folded=%+v failed=%v", folded, failed)
	}
	if want := activityHourStart(saved.refreshedAt); !at.Equal(want) {
		t.Fatalf("refreshed at = %v, want cache hour %v", at, want)
	}
}
