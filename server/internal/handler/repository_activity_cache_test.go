package handler

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/repoactivity"
)

func TestActivityHistoryCacheReusesWindow(t *testing.T) {
	cache := NewActivityHistoryCache(0)
	var loads atomic.Int32
	load := func() (repoactivity.History, error) {
		loads.Add(1)
		return repoactivity.History{Partial: true}, nil
	}
	for range 3 {
		got, err := cache.History(t.Context(), "ws|member|repo|history|a|b", load)
		if err != nil || !got.Partial {
			t.Fatalf("history %+v err=%v", got, err)
		}
	}
	if loads.Load() != 1 {
		t.Fatalf("loads=%d want 1", loads.Load())
	}
}

func TestActivityHistoryCacheSharesConcurrentLoad(t *testing.T) {
	cache := NewActivityHistoryCache(0)
	var loads atomic.Int32
	release := make(chan struct{})
	load := func() (repoactivity.History, error) {
		loads.Add(1)
		<-release
		return repoactivity.History{Commits: []repoactivity.Commit{{SHA: "x"}}}, nil
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, err := cache.History(t.Context(), "k", load)
			if err != nil || len(got.Commits) != 1 {
				t.Errorf("history %+v err=%v", got, err)
			}
		}()
	}
	// Give the goroutines time to queue on the same key before the load returns.
	time.Sleep(20 * time.Millisecond)
	close(release)
	wg.Wait()
	if loads.Load() != 1 {
		t.Fatalf("loads=%d want 1", loads.Load())
	}
}

func TestActivityHistoryCacheDoesNotCacheFailures(t *testing.T) {
	cache := NewActivityHistoryCache(0)
	var loads atomic.Int32
	boom := errors.New("provider down")
	_, err := cache.History(t.Context(), "k", func() (repoactivity.History, error) {
		loads.Add(1)
		return repoactivity.History{}, boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("err=%v", err)
	}
	if _, err := cache.History(t.Context(), "k", func() (repoactivity.History, error) {
		loads.Add(1)
		return repoactivity.History{}, nil
	}); err != nil {
		t.Fatal(err)
	}
	if loads.Load() != 2 {
		t.Fatalf("loads=%d want 2", loads.Load())
	}
}

func TestActivityHistoryCacheExpires(t *testing.T) {
	cache := NewActivityHistoryCache(0)
	cache.ttl = 10 * time.Millisecond
	var loads atomic.Int32
	load := func() (repoactivity.History, error) {
		loads.Add(1)
		return repoactivity.History{}, nil
	}
	if _, err := cache.History(t.Context(), "k", load); err != nil {
		t.Fatal(err)
	}
	time.Sleep(20 * time.Millisecond)
	if _, err := cache.History(t.Context(), "k", load); err != nil {
		t.Fatal(err)
	}
	if loads.Load() != 2 {
		t.Fatalf("loads=%d want 2", loads.Load())
	}
}

func TestNilActivityHistoryCacheLoadsEveryTime(t *testing.T) {
	var cache *ActivityHistoryCache
	var loads atomic.Int32
	load := func() (repoactivity.History, error) {
		loads.Add(1)
		return repoactivity.History{}, nil
	}
	for range 2 {
		if _, err := cache.History(t.Context(), "k", load); err != nil {
			t.Fatal(err)
		}
	}
	if loads.Load() != 2 {
		t.Fatalf("loads=%d want 2", loads.Load())
	}
}

// A caller that joined another request's load gives up when its own request
// ends, and the load it joined is unaffected.
func TestActivityHistoryCacheWaiterHonoursItsContext(t *testing.T) {
	cache := NewActivityHistoryCache(0)
	started, release, loaded := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		_, err := cache.History(context.Background(), "k", func() (repoactivity.History, error) {
			close(started)
			<-release
			return repoactivity.History{Partial: true}, nil
		})
		loaded <- err
	}()
	<-started
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	waited := make(chan error, 1)
	go func() {
		_, err := cache.History(ctx, "k", func() (repoactivity.History, error) {
			t.Error("the waiter started a second load")
			return repoactivity.History{}, nil
		})
		waited <- err
	}()
	select {
	case err := <-waited:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("waiter err=%v want context.Canceled", err)
		}
	case <-time.After(10 * time.Second):
		t.Error("the waiter ignored its cancelled context")
	}
	close(release)
	if err := <-loaded; err != nil {
		t.Fatal(err)
	}
}

// Expired windows go as soon as another one is stored, well below capacity.
func TestActivityHistoryCacheDropsExpiredEntries(t *testing.T) {
	cache := NewActivityHistoryCache(0)
	load := func() (repoactivity.History, error) { return repoactivity.History{}, nil }
	for _, key := range []string{"old", "fresh"} {
		if _, err := cache.History(t.Context(), key, load); err != nil {
			t.Fatal(err)
		}
	}
	cache.entries["old"].at = time.Now().Add(-cache.ttl)
	if _, err := cache.History(t.Context(), "new", load); err != nil {
		t.Fatal(err)
	}
	if cache.entries["old"] != nil || cache.entries["fresh"] == nil || cache.entries["new"] == nil {
		t.Fatalf("entries after insert: %v", cache.entries)
	}
}

// The board refreshes a minute after it received the data, so an entry must
// outlive that minute.
func TestActivityHistoryCacheOutlivesBoardRefresh(t *testing.T) {
	cache := NewActivityHistoryCache(0)
	var loads atomic.Int32
	load := func() (repoactivity.History, error) {
		loads.Add(1)
		return repoactivity.History{}, nil
	}
	if _, err := cache.History(t.Context(), "k", load); err != nil {
		t.Fatal(err)
	}
	cache.entries["k"].at = time.Now().Add(-65 * time.Second)
	if _, err := cache.History(t.Context(), "k", load); err != nil {
		t.Fatal(err)
	}
	if loads.Load() != 1 {
		t.Fatalf("loads=%d want 1", loads.Load())
	}
}
