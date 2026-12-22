package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/multica-ai/multica/server/internal/repoactivity"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// evidenceCountingDB counts the tool-output scans behind origin evidence.
type evidenceCountingDB struct {
	dbExecutor
	scans atomic.Int32
}

func (d *evidenceCountingDB) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	if strings.Contains(sql, "regexp_matches") {
		d.scans.Add(1)
	}
	return d.dbExecutor.Query(ctx, sql, args...)
}

// A board load classifies every repository at once. They share one scan, and
// each repository keeps the push ranges its own host expanded.
func TestClassifyActivityOriginSharesEvidence(t *testing.T) {
	at := time.Date(2026, 3, 4, 10, 0, 0, 0, time.UTC)
	since, until := at.Add(-time.Hour), at.Add(time.Hour)
	old := strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	seed := func(slug string) string {
		ws := dbfx.Workspace(t, "Evidence "+slug, "evidence-"+slug+"-"+uuid.NewString())
		owner := dbfx.User(t, "Evidence owner", uuid.NewString()+"@example.invalid")
		dbfx.Member(t, ws, owner, "member")
		agent := dbfx.Agent(t, "Evidence agent", "", testutil.Cols{"workspace_id": ws, "owner_id": owner})
		task := dbfx.Task(t, agent, testutil.Cols{"status": "completed",
			"started_at": at.Add(-5 * time.Minute), "completed_at": at.Add(5 * time.Minute)})
		dbfx.Exec(t, `INSERT INTO task_message (task_id, seq, type, output, created_at) VALUES ($1, 1, 'tool_result', $2, $3)`,
			task, "   "+old+"..bbbbbbb  agent/x -> agent/x\n", at)
		return ws
	}
	ws := seed("shared")

	counting := &evidenceCountingDB{dbExecutor: testHandler.DB}
	h := &Handler{Queries: testHandler.Queries, DB: counting, ActivityHistoryCache: NewActivityHistoryCache(0)}
	const repos = 8
	var wg sync.WaitGroup
	for i := range repos {
		wg.Go(func() {
			// Only this repository's host places its commit in the range.
			own, foreign := fmt.Sprintf("%040x", i+1), fmt.Sprintf("%040x", (i+1)%repos+1)
			client := repoactivity.Client{Provider: "gitea", ReadProject: func(context.Context, string) (*http.Response, error) {
				return activityReply(200, fmt.Sprintf(`{"commits":[{"sha":%q}]}`, own)), nil
			}}
			hist := repoactivity.History{Commits: []repoactivity.Commit{
				{SHA: own, Author: "Nobody", CommittedAt: at}, {SHA: foreign, Author: "Nobody", CommittedAt: at},
			}}
			repo := fmt.Sprintf("%s-%d", old, i)
			if err := h.classifyActivityOrigin(t.Context(), parseUUID(ws), client, repo, since, until, &hist); err != nil {
				t.Error(err)
				return
			}
			if hist.Commits[0].Origin != repoactivity.OriginMultica || hist.Commits[1].Origin != repoactivity.OriginOther {
				t.Errorf("repository %d origins = %q, %q", i, hist.Commits[0].Origin, hist.Commits[1].Origin)
			}
		})
	}
	wg.Wait()
	if got := counting.scans.Load(); got != 1 {
		t.Fatalf("tool output scans = %d for %d repositories, want 1", got, repos)
	}

	// Another window and another workspace read their own evidence.
	other := seed("other")
	for _, read := range []struct {
		ws           string
		since, until time.Time
	}{{ws, since.Add(-time.Hour), until}, {ws, since, until.Add(time.Hour)}, {other, since, until}} {
		if _, err := h.cachedOriginEvidence(t.Context(), parseUUID(read.ws), read.since, read.until); err != nil {
			t.Fatal(err)
		}
	}
	if got := counting.scans.Load(); got != 4 {
		t.Fatalf("tool output scans = %d, want one more per window and workspace (4)", got)
	}
}

// The request that started a read may end first; the others still get it.
func TestActivityEvidenceSurvivesFirstCaller(t *testing.T) {
	cache := newActivityEvidenceCache()
	started, release := make(chan struct{}), make(chan struct{})
	load := func(ctx context.Context) (repoactivity.OriginEvidence, error) {
		close(started)
		<-release
		return repoactivity.OriginEvidence{Pushes: []repoactivity.PushRange{{New: "bbbbbbb"}}}, ctx.Err()
	}
	ctx, cancel := context.WithCancel(t.Context())
	first := make(chan error, 1)
	go func() {
		_, err := cache.get(ctx, "k", load)
		first <- err
	}()
	<-started
	cancel()
	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Fatalf("first caller err=%v want context.Canceled", err)
	}
	close(release)
	got, err := cache.get(t.Context(), "k", load)
	if err != nil || len(got.Pushes) != 1 {
		t.Fatalf("second caller got %+v err=%v", got, err)
	}
}

func TestActivityEvidenceReloadsFailuresAndExpired(t *testing.T) {
	cache := newActivityEvidenceCache()
	boom := errors.New("database down")
	fail := true
	loads := 0
	get := func() error {
		_, err := cache.get(t.Context(), "k", func(context.Context) (repoactivity.OriginEvidence, error) {
			loads++
			if fail {
				return repoactivity.OriginEvidence{}, boom
			}
			return repoactivity.OriginEvidence{}, nil
		})
		return err
	}
	if err := get(); !errors.Is(err, boom) {
		t.Fatalf("err=%v want the load failure", err)
	}
	fail = false
	for range 2 {
		if err := get(); err != nil {
			t.Fatal(err)
		}
	}
	if loads != 2 {
		t.Fatalf("loads=%d want a failure reloaded once and then kept", loads)
	}
	cache.entries["k"].at = time.Now().Add(-cache.ttl)
	if err := get(); err != nil {
		t.Fatal(err)
	}
	if loads != 3 {
		t.Fatalf("loads=%d want an expired entry reloaded", loads)
	}
}
