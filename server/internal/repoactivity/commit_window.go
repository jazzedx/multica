package repoactivity

import (
	"context"
	"time"
)

// CommitWindow contains only the provider's raw rows, in provider order.
// Attribution and upstream membership are reapplied on every load.
type CommitWindow struct {
	Since, Until time.Time
	Live         bool
	Rows         []Commit
}

type CommitArchive interface {
	Load(context.Context) (CommitWindow, error)
	Save(context.Context, CommitWindow) error
}

// A date watermark alone loses backdated commits introduced by a merge.
// Reuse a tail only when the new prefix connects to its exact tip through
// single-parent commits. A rewrite or merge forces a new scan.
func reusableTail(fresh, old []Commit) (int, bool) {
	if len(old) == 0 || len(fresh) == 0 {
		return 0, false
	}
	for i, row := range fresh {
		if row.SHA == old[0].SHA {
			overlap := fresh[i:]
			if len(overlap) > len(old) {
				return 0, false
			}
			for j, v := range overlap {
				if old[j].SHA != v.SHA {
					return 0, false
				}
			}
			return len(overlap), true
		}
		if len(row.Parents) != 1 || i+1 < len(fresh) && row.Parents[0] != fresh[i+1].SHA {
			return 0, false
		}
	}
	return 0, false
}

func (c Client) commitWindow(ctx context.Context, since, until time.Time, first []Commit, more bool) ([]Commit, bool, error) {
	var old CommitWindow
	now := time.Now()
	if c.Archive != nil && more && len(first) > 0 {
		if saved, err := c.Archive.Load(ctx); err == nil && !since.Before(saved.Since) &&
			(until.Equal(saved.Until) || saved.Live && (until.After(saved.Until) || until.After(now))) {
			old = saved
		}
	}
	seen := make(map[string]bool)
	out := make([]Commit, 0, len(first))
	appendRows := func(rows []Commit) {
		for _, v := range rows {
			if !seen[v.SHA] && inside(v.CommittedAt, since, until) {
				seen[v.SHA] = true
				out = append(out, v)
			}
		}
	}
	appendRows(first)
	prefix := -1
	stalled := 0
	for page := 2; more; page++ {
		if len(old.Rows) > 0 && seen[old.Rows[0].SHA] {
			if offset, ok := reusableTail(out, old.Rows); ok {
				prefix = len(out) - offset
				appendRows(old.Rows[offset:])
				break
			}
			old = CommitWindow{}
		}
		// Relays only accept four pages per time window. Subdivide the
		// remaining query without changing their approved request shape.
		if c.Provider == "gitlab" && c.ReadProject != nil && page > maxPages {
			rows, partial, err := c.splitCommits(ctx, since, until)
			if err != nil || partial {
				return out, true, err
			}
			appendRows(rows)
			break
		}
		if err := ctx.Err(); err != nil {
			return nil, false, err
		}
		rows, next, err := c.commitPage(ctx, page, since, until)
		if err != nil {
			return nil, false, err
		}
		before := len(out)
		appendRows(rows)
		if len(out) == before {
			stalled++
			if next && stalled >= maxPages-1 {
				return out, true, nil
			}
		} else {
			stalled = 0
		}
		more = next
	}
	// Persist every successful window, including short ones: the company
	// overview and workspace/member code totals read this archive, and many
	// repositories have fewer commits than one provider page in a window.
	if c.Archive != nil && len(out) > 0 {
		window := CommitWindow{Since: since, Until: until, Live: until.After(now), Rows: out}
		if prefix >= 0 && len(old.Rows) > 0 {
			window.Since = old.Since
			window.Rows = append(out[:prefix:prefix], old.Rows...)
		}
		_ = c.Archive.Save(ctx, window)
	}
	return out, false, nil
}

func (c Client) splitCommits(ctx context.Context, since, until time.Time) ([]Commit, bool, error) {
	if until.Sub(since) <= time.Second {
		return nil, true, nil
	}
	mid := since.Add(until.Sub(since) / 2)
	// An overlapping inclusive end at the provider is removed by inside.
	var rows []Commit
	for _, bounds := range [][2]time.Time{{mid, until}, {since, mid}} {
		first, more, err := c.commitPage(ctx, 1, bounds[0], bounds[1])
		if err != nil {
			return nil, false, err
		}
		c.Archive = nil
		window, partial, err := c.commitWindow(ctx, bounds[0], bounds[1], first, more)
		if err != nil || partial {
			return nil, partial, err
		}
		rows = append(rows, window...)
	}
	return rows, false, nil
}
