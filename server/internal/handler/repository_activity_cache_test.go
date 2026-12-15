package handler

import (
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
		got, err := cache.History("ws|member|repo|history|a|b", load)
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
			got, err := cache.History("k", load)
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
	_, err := cache.History("k", func() (repoactivity.History, error) {
		loads.Add(1)
		return repoactivity.History{}, boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("err=%v", err)
	}
	if _, err := cache.History("k", func() (repoactivity.History, error) {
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
	if _, err := cache.History("k", load); err != nil {
		t.Fatal(err)
	}
	time.Sleep(20 * time.Millisecond)
	if _, err := cache.History("k", load); err != nil {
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
		if _, err := cache.History("k", load); err != nil {
			t.Fatal(err)
		}
	}
	if loads.Load() != 2 {
		t.Fatalf("loads=%d want 2", loads.Load())
	}
}
