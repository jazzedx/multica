package handler

import (
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestRepositoryActivitySnapshotServesReloads(t *testing.T) {
	ctx := t.Context()
	ws := dbfx.Workspace(t, "Snapshot", "snapshot-"+uuid.NewString())
	repo := repoactivity.Key(uuid.NewString())
	user := dbfx.User(t, "Snapshot Reader", "snapshot-"+uuid.NewString()+"@example.test")
	dbfx.Member(t, ws, user, "admin")
	dbfx.Cleanup(t, `DELETE FROM repository_activity_snapshots WHERE repository_id=$1`, repo)
	h := &Handler{DB: testPool, Queries: testHandler.Queries}
	member := db.Member{UserID: parseUUID(user), WorkspaceID: parseUUID(ws)}
	since := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	until := time.Date(2026, 12, 25, 23, 59, 59, 0, time.UTC)
	a := activityQuery{since: since, until: until, page: 1, size: 20}
	loaded := repoactivity.History{
		Commits: []repoactivity.Commit{{SHA: "abc", CommittedAt: since.Add(time.Hour), Author: "Reader"}},
		Partial: false,
	}

	var loads atomic.Int32
	load := func() (repoactivity.History, error) {
		loads.Add(1)
		return loaded, nil
	}
	client := repoactivity.Client{CacheScope: "ws"}
	first, err := h.cachedRepositoryActivity(ctx, parseUUID(ws), member, repo, client, a, "history", load)
	if err != nil {
		t.Fatal(err)
	}
	if loads.Load() != 1 || len(first.Commits) != 1 || first.RefreshedAt.IsZero() {
		t.Fatalf("first load = %d commits=%d refreshed=%v", loads.Load(), len(first.Commits), first.RefreshedAt)
	}

	// A fresh process (new in-memory cache) reopening the page reads the row
	// instead of calling the code host again.
	reopened := &Handler{DB: testPool, Queries: testHandler.Queries, ActivityHistoryCache: NewActivityHistoryCache(0)}
	second, err := reopened.cachedRepositoryActivity(ctx, parseUUID(ws), member, repo, client, a, "history", load)
	if err != nil {
		t.Fatal(err)
	}
	if loads.Load() != 1 || len(second.Commits) != 1 || second.Commits[0].SHA != "abc" || second.RefreshedAt.IsZero() || second.ObservedAt.IsZero() {
		t.Fatalf("reopened load = %d %+v", loads.Load(), second)
	}

	// The observation round records when it last confirmed the window.
	row := activitySnapshot{workspace: parseUUID(ws), repository: repo, scope: "ws", kind: "history", since: since, until: until}
	checked := time.Now().UTC().Add(time.Minute).Truncate(time.Microsecond)
	if err := h.touchActivitySnapshotObserved(ctx, row, checked); err != nil {
		t.Fatal(err)
	}
	snap, ok, err := h.loadActivitySnapshot(ctx, row)
	if err != nil || !ok {
		t.Fatalf("snapshot = %v %v", ok, err)
	}
	if !snap.observedAt.Equal(checked) || !snap.refreshedAt.Equal(first.RefreshedAt.Truncate(time.Microsecond)) {
		t.Fatalf("observed=%v refreshed=%v first=%v", snap.observedAt, snap.refreshedAt, first.RefreshedAt)
	}
	if snap.headSHA != "abc" {
		t.Fatalf("head sha = %q", snap.headSHA)
	}
}

func TestRepositoryActivitySnapshotSkipsWhenScopeEmpty(t *testing.T) {
	ctx := t.Context()
	repo := repoactivity.Key(uuid.NewString())
	h := &Handler{DB: testPool, Queries: testHandler.Queries}
	ws := dbfx.Workspace(t, "Snapshot Scope", "snapshot-scope-"+uuid.NewString())
	member := db.Member{UserID: parseUUID(uuid.NewString())}
	a := activityQuery{since: time.Now().Add(-time.Hour), until: time.Now(), page: 1, size: 20}
	var loads atomic.Int32
	_, err := h.cachedRepositoryActivity(ctx, parseUUID(ws), member, repo, repoactivity.Client{}, a, "history", func() (repoactivity.History, error) {
		loads.Add(1)
		return repoactivity.History{}, nil
	})
	if err != nil || loads.Load() != 1 {
		t.Fatalf("loads=%d err=%v", loads.Load(), err)
	}
	var count int
	if err := testPool.QueryRow(ctx, `SELECT count(*) FROM repository_activity_snapshots WHERE repository_id=$1`, repo).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("snapshot rows = %d", count)
	}
	_ = testutil.Cols{}
}

func TestSnapshotNeedsIdentity(t *testing.T) {
	withCommit := repoactivity.History{Commits: []repoactivity.Commit{{SHA: "a"}}}
	if !snapshotNeedsIdentity(activitySnapshot{kind: "history", history: withCommit}) {
		t.Fatal("older snapshot with commits must refresh identities once")
	}
	withCommit.IdentityVersion = activityIdentityVersion
	if snapshotNeedsIdentity(activitySnapshot{kind: "history", history: withCommit}) {
		t.Fatal("current snapshot must not refresh identities again")
	}
	if snapshotNeedsIdentity(activitySnapshot{kind: "merges", history: withCommit}) {
		t.Fatal("merges snapshot has no commit identities")
	}
	if snapshotNeedsIdentity(activitySnapshot{kind: "history", history: repoactivity.History{}}) {
		t.Fatal("empty window needs no identity refresh")
	}
}

func TestActivitySnapshotOnDemandCooldown(t *testing.T) {
	s := &activitySnapshotState{}
	now := time.Now().UTC()
	if !s.onDemandDue("k", now) {
		t.Fatal("first check must be due")
	}
	s.markOnDemand("k", now)
	if s.onDemandDue("k", now.Add(30*time.Second)) {
		t.Fatal("cooldown must suppress the next head check")
	}
	if !s.onDemandDue("k", now.Add(activitySnapshotOnDemandCooldown+time.Second)) {
		t.Fatal("cooldown must expire after the window")
	}
	if !s.onDemandDue("other-key", now) {
		t.Fatal("cooldown is per snapshot key")
	}
}
