package handler

import (
	"context"
	"sync"
	"time"

	"github.com/multica-ai/multica/server/internal/repoactivity"
)

// activityCacheTTL bounds how long an attributed repository window stays
// reusable. One board load asks for a current window, the window before it and
// the open pulls; the pager and the once-a-minute auto-refresh then re-ask for
// the same windows. Within the TTL those requests cost a map lookup instead of
// a provider sweep, and the sweep is the slow part (each page is a round trip
// to the code host, or through the relay for GitLab). The board counts its
// 60-second refresh from when it received the data, which is after the entry was
// stored, so the TTL is longer than that interval: at 60 seconds every refresh
// would find its entry just expired.
const (
	activityCacheTTL      = 90 * time.Second
	activityCacheCapacity = 512
)

// ActivityHistoryCache memoizes provider histories per window. Concurrent
// readers of one key share a single load, so a burst of board requests does not
// multiply provider traffic. A nil cache is safe: every lookup loads.
type ActivityHistoryCache struct {
	mu       sync.Mutex
	ttl      time.Duration
	capacity int
	entries  map[string]*activityCacheEntry
	// evidence is shared by every repository of a workspace window.
	evidence *activityEvidenceCache
}

type activityCacheEntry struct {
	ready chan struct{}
	at    time.Time
	value repoactivity.History
	err   error
}

// NewActivityHistoryCache returns a cache bounded by capacity entries. A zero or
// negative capacity selects the default.
func NewActivityHistoryCache(capacity int) *ActivityHistoryCache {
	if capacity <= 0 {
		capacity = activityCacheCapacity
	}
	return &ActivityHistoryCache{
		ttl:      activityCacheTTL,
		capacity: capacity,
		entries:  map[string]*activityCacheEntry{},
		evidence: newActivityEvidenceCache(),
	}
}

// History returns the cached history for key or loads it. Failures are never
// cached: a provider blip must not pin an empty board for the whole TTL.
//
// ctx is the caller's own: a caller waiting for another request's load stops
// waiting when it ends. load still runs on the loading caller's request, whose
// provider credentials are released when that request ends.
func (c *ActivityHistoryCache) History(ctx context.Context, key string, load func() (repoactivity.History, error)) (repoactivity.History, error) {
	if c == nil {
		return load()
	}
	now := time.Now()
	c.mu.Lock()
	if entry := c.entries[key]; entry != nil {
		if entry.at.IsZero() {
			c.mu.Unlock()
			select {
			case <-entry.ready:
				return entry.value, entry.err
			case <-ctx.Done():
				return repoactivity.History{}, ctx.Err()
			}
		}
		if entry.err == nil && now.Sub(entry.at) < c.ttl {
			c.mu.Unlock()
			return entry.value, nil
		}
	}
	entry := &activityCacheEntry{ready: make(chan struct{})}
	c.entries[key] = entry
	c.mu.Unlock()

	value, err := load()

	c.mu.Lock()
	entry.value, entry.err, entry.at = value, err, time.Now()
	if err != nil {
		delete(c.entries, key)
	}
	c.pruneLocked()
	close(entry.ready)
	c.mu.Unlock()
	return value, err
}

// pruneLocked drops every expired entry, then finished ones down to capacity.
// Window keys move with the clock, so an expired entry is rarely asked for
// again and would otherwise hold a full history until the cache filled up.
func (c *ActivityHistoryCache) pruneLocked() {
	now := time.Now()
	for key, entry := range c.entries {
		if !entry.at.IsZero() && now.Sub(entry.at) >= c.ttl {
			delete(c.entries, key)
		}
	}
	for key, entry := range c.entries {
		if len(c.entries) <= c.capacity {
			return
		}
		if !entry.at.IsZero() {
			delete(c.entries, key)
		}
	}
}
