package repoactivity

import (
	"context"
	"time"
)

// WatchCommits only uses the existing read-only activity endpoints. Relays
// and published SSH reports expose their configured history, never an
// arbitrary ref selected by a task.
func (c Client) WatchCommits(ctx context.Context, branch string, since, until time.Time) ([]Commit, error) {
	if c.SSH != nil {
		return c.SSH.Commits, nil
	}
	if c.ReadProject != nil {
		branch = ""
	}
	var out []Commit
	for page := 1; page <= maxPages; page++ {
		rows, more, err := c.commitPageForBranch(ctx, page, since, until, branch)
		if err != nil {
			return nil, err
		}
		out = append(out, rows...)
		if !more {
			break
		}
	}
	return out, nil
}
