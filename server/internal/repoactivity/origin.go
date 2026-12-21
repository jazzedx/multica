package repoactivity

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"
)

// Commit origins (VTX-160) classify a commit by how it was produced. The
// empty origin belongs to a commit outside the classification: an upstream
// commit.
const (
	OriginMultica         = "multica"
	OriginMulticaInferred = "multica_inferred"
	OriginAiOutside       = "ai_outside"
	OriginOther           = "other"
)

const (
	// originStartSlack and originEndSlack widen a task's run window before
	// started_at and after completed_at: a runtime commits while it is still
	// starting and right before it reports completion.
	originStartSlack = 10 * time.Minute
	originEndSlack   = 15 * time.Minute

	// compareBudget and compareConcurrency bound the compare reads one window
	// waits for; whatever they leave unresolved keeps its tip-only set. A
	// range's commits never change, so each result is kept per repository and
	// range for compareCacheTTL and a board that refreshes every minute pays
	// for a range once. A host failure is asked again after compareRetryAfter;
	// a range the host refuses to expand would answer the same way every time
	// and is kept for the full TTL.
	compareBudget      = 2 * time.Second
	compareConcurrency = 4
	compareCacheTTL    = 10 * time.Minute
	compareRetryAfter  = time.Minute
	compareCacheSize   = 4096
	compareMaxCommits  = 5000
)

var shortSHA = regexp.MustCompile(`^[0-9a-f]{7,40}$`)

// TaskWindow is an agent task's run window: started_at through completed_at,
// with a task still running ending now.
type TaskWindow struct {
	Start, End time.Time
}

// PushRange is one `git push` an agent task performed, as its tool result
// echoed it: the old..new range and the window of the pushing task. Commits
// is what the host says the range contains; until the host answers it holds
// the new tip only.
type PushRange struct {
	Old, New string
	Window   TaskWindow
	Commits  map[string]bool
}

// OriginEvidence is what a workspace knows about its agent tasks for a window.
type OriginEvidence struct {
	// Windows lists, per normalized member name, the run windows of the tasks
	// that member initiated.
	Windows map[string][]TaskWindow
	Pushes  []PushRange
}

// AddWindow records the run window of a task the named member initiated.
func (e *OriginEvidence) AddWindow(member string, w TaskWindow) {
	key := originName(member)
	if key == "" {
		return
	}
	if e.Windows == nil {
		e.Windows = map[string][]TaskWindow{}
	}
	e.Windows[key] = append(e.Windows[key], w)
}

// AddPush records a push range echoed by a task's tool result.
func (e *OriginEvidence) AddPush(old, new string, w TaskWindow) {
	e.Pushes = append(e.Pushes, PushRange{Old: old, New: new, Window: w})
}

func originName(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func windowHolds(w TaskWindow, t time.Time) bool {
	return !t.Before(w.Start.Add(-originStartSlack)) && !t.After(w.End.Add(originEndSlack))
}

// tipHolds reports whether sha is the tip a push echoed. `git push` prints
// abbreviated hashes, so a short tip matches by prefix.
func tipHolds(tip, sha string) bool {
	return tip != "" && (tip == sha || len(tip) < len(sha) && strings.HasPrefix(sha, tip))
}

// Classify decides one commit's origin from the evidence alone: a commit the
// host places in a push an agent task made during that task's run is
// confirmed; otherwise a commit made while a same-named member's task was
// running is inferred; otherwise an AI co-author trailer marks a commit made
// with an AI outside this workspace's pipeline; everything else is a plain
// commit. Upstream rows are left to Apply.
func (e OriginEvidence) Classify(c Commit) string {
	return e.classify(c.SHA, c.Author, c.CommittedAt, c.AICoAuthored)
}

func (e OriginEvidence) classify(sha, author string, at time.Time, aiCoAuthored bool) string {
	for i := range e.Pushes {
		p := &e.Pushes[i]
		if (p.Commits[sha] || tipHolds(p.New, sha)) && windowHolds(p.Window, at) {
			return OriginMultica
		}
	}
	for _, w := range e.Windows[originName(author)] {
		if windowHolds(w, at) {
			return OriginMulticaInferred
		}
	}
	if aiCoAuthored {
		return OriginAiOutside
	}
	return OriginOther
}

// Apply sets Origin on every commit and merge row of the window. Upstream
// commits keep the empty origin. A merge row takes the origin of its landing
// commit when that commit is listed; otherwise the same rule decides from
// the landing hash, the pull author and the merge time.
func (e OriginEvidence) Apply(h *History) {
	landed := make(map[string]string, len(h.Commits))
	for i := range h.Commits {
		c := &h.Commits[i]
		c.Origin = ""
		if !c.Upstream {
			c.Origin = e.Classify(*c)
		}
		landed[c.SHA] = c.Origin
	}
	for i := range h.Merges {
		m := &h.Merges[i]
		if origin, ok := landed[m.SHA]; ok {
			m.Origin = origin
			continue
		}
		m.Origin = e.classify(m.SHA, m.Author, m.MergedAt, false)
	}
}

// pushCompares keeps compare results per repository and range.
var pushCompares = &compareCache{entries: map[string]compareEntry{}}

type compareEntry struct {
	at   time.Time
	keep time.Duration
	// shas is nil for a range the host will not expand; such an entry is a
	// result too, and is served for keep like any other.
	shas []string
}

type compareCache struct {
	mu      sync.Mutex
	entries map[string]compareEntry
}

func (s *compareCache) get(key string, now time.Time) ([]string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.entries[key]
	if !ok {
		return nil, false
	}
	if now.Sub(entry.at) >= entry.keep {
		delete(s.entries, key)
		return nil, false
	}
	return entry.shas, true
}

// put stores a resolved range, or nil when the host did not expand it.
func (s *compareCache) put(key string, shas []string, keep time.Duration, now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.entries[key]; ok && now.Sub(s.entries[key].at) < s.entries[key].keep {
		return
	}
	s.entries[key] = compareEntry{at: now, keep: keep, shas: shas}
	if len(s.entries) <= compareCacheSize {
		return
	}
	for k, entry := range s.entries {
		if now.Sub(entry.at) >= entry.keep {
			delete(s.entries, k)
		}
	}
	for k := range s.entries {
		if len(s.entries) <= compareCacheSize {
			return
		}
		delete(s.entries, k)
	}
}

// ExpandPushes fills every range's Commits from the host's compare API. It is
// best effort: a range relevant rejects, a client that cannot read the host,
// a host error or the budget leaves the range with its new tip only, and
// nothing here fails the window.
func (c Client) ExpandPushes(ctx context.Context, repo string, pushes []PushRange, relevant func(TaskWindow) bool) {
	type pending struct {
		old, new string
		ranges   []*PushRange
	}
	now := time.Now()
	open := map[string]*pending{}
	for i := range pushes {
		p := &pushes[i]
		p.Commits = map[string]bool{p.New: true}
		if relevant != nil && !relevant(p.Window) ||
			!shortSHA.MatchString(p.Old) || !shortSHA.MatchString(p.New) || p.Old == p.New {
			continue
		}
		key := repo + "|" + p.Old + "|" + p.New
		if shas, ok := pushCompares.get(key, now); ok {
			p.setCommits(shas)
			continue
		}
		if open[key] == nil {
			open[key] = &pending{old: p.Old, new: p.New}
		}
		open[key].ranges = append(open[key].ranges, p)
	}
	if len(open) == 0 {
		return
	}
	keys := make([]string, 0, len(open))
	for key := range open {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	ctx, cancel := context.WithTimeout(ctx, compareBudget)
	defer cancel()
	group, gctx := errgroup.WithContext(ctx)
	group.SetLimit(compareConcurrency)
	for _, key := range keys {
		task := open[key]
		group.Go(func() error {
			shas, err := c.compareCommits(gctx, task.old, task.new)
			keep := compareCacheTTL
			switch {
			case err != nil:
				shas = nil
				if !errors.Is(err, ErrMissing) && !errors.Is(err, ErrLimited) && !errors.Is(err, ErrDenied) {
					keep = compareRetryAfter
				}
			case len(shas) > compareMaxCommits:
				// A range this large says nothing about who made a commit.
				shas = nil
			}
			pushCompares.put(key, shas, keep, time.Now())
			return nil
		})
	}
	_ = group.Wait()
	now = time.Now()
	for _, key := range keys {
		if shas, ok := pushCompares.get(key, now); ok {
			for _, p := range open[key].ranges {
				p.setCommits(shas)
			}
		}
	}
}

func (p *PushRange) setCommits(shas []string) {
	p.Commits = make(map[string]bool, len(shas)+1)
	for _, sha := range shas {
		p.Commits[sha] = true
	}
	p.Commits[p.New] = true
}

// compareCommits asks the host which commits a push range added: reachable
// from new, not from old.
func (c Client) compareCommits(ctx context.Context, old, new string) ([]string, error) {
	if c.Provider == "ssh" || c.ReadProject == nil && c.Base == "" {
		return nil, ErrDenied
	}
	var row struct {
		Commits []struct {
			SHA string `json:"sha"`
			ID  string `json:"id"`
		} `json:"commits"`
	}
	var err error
	if c.Provider == "gitlab" {
		_, err = c.json(ctx, "/repository/compare", url.Values{"from": {old}, "to": {new}}, &row)
	} else {
		_, err = c.json(ctx, "/compare/"+old+"..."+new, nil, &row)
	}
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(row.Commits))
	for _, v := range row.Commits {
		sha := v.SHA
		if c.Provider == "gitlab" {
			sha = v.ID
		}
		if SHA.MatchString(sha) {
			out = append(out, sha)
		}
	}
	return out, nil
}
