package handler

import (
	"context"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/repoactivity"
)

// The agent-task evidence behind commit origins depends on the workspace and
// the window only, never on the repository, and reading it scans every tool
// result of the window's tasks. A pipeline board asks for one window per
// repository, so those requests share a single read here.
const (
	// activityEvidenceTTL is how far behind the workspace's tasks an origin
	// label may lag.
	activityEvidenceTTL      = 2 * time.Minute
	activityEvidenceCapacity = 64
	// activityEvidenceTimeout bounds a read that no request bounds. It matches
	// the budget of a repository activity request.
	activityEvidenceTimeout = 35 * time.Second
)

// activityEvidenceCache shares one evidence read among concurrent callers and
// keeps the result for the TTL. A nil cache is safe: every lookup loads.
type activityEvidenceCache struct {
	mu      sync.Mutex
	ttl     time.Duration
	entries map[string]*activityEvidenceEntry
}

type activityEvidenceEntry struct {
	ready chan struct{}
	at    time.Time // zero while loading
	value repoactivity.OriginEvidence
	err   error
}

func newActivityEvidenceCache() *activityEvidenceCache {
	return &activityEvidenceCache{ttl: activityEvidenceTTL, entries: map[string]*activityEvidenceEntry{}}
}

// cachedOriginEvidence is activityOriginEvidence behind the shared cache.
// Origins are workspace facts, so the key carries no member.
func (h *Handler) cachedOriginEvidence(ctx context.Context, ws pgtype.UUID, since, until time.Time) (repoactivity.OriginEvidence, error) {
	var cache *activityEvidenceCache
	if h.ActivityHistoryCache != nil {
		cache = h.ActivityHistoryCache.evidence
	}
	key := strings.Join([]string{
		uuidToString(ws), since.UTC().Format(time.RFC3339Nano), until.UTC().Format(time.RFC3339Nano),
	}, "|")
	return cache.get(ctx, key, func(ctx context.Context) (repoactivity.OriginEvidence, error) {
		return h.activityOriginEvidence(ctx, ws, since, until)
	})
}

// get returns the evidence for key, reading it at most once at a time. The
// read outlives the caller that started it, because one aborted repository
// request must not fail the others waiting for the same evidence; each caller
// still stops waiting when its own request ends. Failures are not kept.
func (c *activityEvidenceCache) get(ctx context.Context, key string, load func(context.Context) (repoactivity.OriginEvidence, error)) (repoactivity.OriginEvidence, error) {
	if c == nil {
		return load(ctx)
	}
	c.mu.Lock()
	entry := c.entries[key]
	if entry == nil || !entry.at.IsZero() && time.Since(entry.at) >= c.ttl {
		entry = &activityEvidenceEntry{ready: make(chan struct{})}
		c.entries[key] = entry
		go c.fill(context.WithoutCancel(ctx), key, entry, load)
	}
	c.mu.Unlock()

	select {
	case <-entry.ready:
	case <-ctx.Done():
		return repoactivity.OriginEvidence{}, ctx.Err()
	}
	// ExpandPushes writes each range's Commits for one repository, so every
	// caller gets its own ranges. Windows is only read and stays shared.
	evidence := entry.value
	evidence.Pushes = slices.Clone(evidence.Pushes)
	return evidence, entry.err
}

func (c *activityEvidenceCache) fill(ctx context.Context, key string, entry *activityEvidenceEntry, load func(context.Context) (repoactivity.OriginEvidence, error)) {
	ctx, cancel := context.WithTimeout(ctx, activityEvidenceTimeout)
	defer cancel()
	value, err := load(ctx)

	c.mu.Lock()
	defer c.mu.Unlock()
	entry.value, entry.err, entry.at = value, err, time.Now()
	if err != nil {
		delete(c.entries, key)
	}
	c.pruneLocked()
	close(entry.ready)
}

// pruneLocked drops expired entries, then finished ones down to capacity.
func (c *activityEvidenceCache) pruneLocked() {
	for key, entry := range c.entries {
		if !entry.at.IsZero() && time.Since(entry.at) >= c.ttl {
			delete(c.entries, key)
		}
	}
	for key, entry := range c.entries {
		if len(c.entries) <= activityEvidenceCapacity {
			return
		}
		if !entry.at.IsZero() {
			delete(c.entries, key)
		}
	}
}
