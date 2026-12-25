package welink

import (
	"sync"
	"time"
)

// Quota is a sliding one-minute send budget for one sender process. The real
// messages/v2/send limit is 1500 requests per minute per client_id (02-evidence)
// and it is configurable through MULTICA_WELINK_QUOTA_PER_MINUTE. A non-positive
// limit disables the quota.
type Quota struct {
	mu     sync.Mutex
	limit  int
	window time.Duration
	sent   []time.Time
}

// NewQuota builds a limiter for limit sends per minute.
func NewQuota(limit int) *Quota {
	return &Quota{limit: limit, window: time.Minute}
}

// Allow reports whether a send is permitted at now, recording it when it is.
func (q *Quota) Allow(now time.Time) bool {
	if q == nil || q.limit <= 0 {
		return true
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	cutoff := now.Add(-q.window)
	kept := q.sent[:0]
	for _, t := range q.sent {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	q.sent = kept
	if len(q.sent) >= q.limit {
		return false
	}
	q.sent = append(q.sent, now)
	return true
}
