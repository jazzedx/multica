// Package repoactivity reads a configured repository through its hosting API.
package repoactivity

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"
)

const (
	providerPage = 25
	maxPages     = 4
	maxBody      = 4 << 20
	maxPatch     = 96 << 10
)

var (
	errEmptyRepository = errors.New("empty git repository")
	ErrDenied          = errors.New("repository access denied by provider")
	ErrMissing         = errors.New("repository or revision not found")
	ErrProvider        = errors.New("repository provider unavailable or returned invalid data")
	ErrLimited         = errors.New("repository response exceeds the size limit")
	ErrRate            = errors.New("repository provider rate limit exceeded")
	SHA                = regexp.MustCompile(`^(?:[a-f0-9]{40}|[a-f0-9]{64})$`)
)

type Commit struct {
	Parents     []string  `json:"parents,omitempty"`
	Upstream    bool      `json:"upstream,omitempty"`
	SHA         string    `json:"sha"`
	Subject     string    `json:"subject"`
	Author      string    `json:"author"`
	AuthorEmail string    `json:"author_email,omitempty"`
	CommittedAt time.Time `json:"committed_at"`
	Additions   *int      `json:"additions"`
	Deletions   *int      `json:"deletions"`
	Attribution string    `json:"attribution"`
	// AICoAuthored reports an AI co-author trailer in the message. It is a
	// fact of the commit, so it survives the raw-row archive; the origin the
	// board derives from it does not.
	AICoAuthored bool   `json:"ai_co_authored,omitempty"`
	AgentName    string `json:"agent_name,omitempty"`
	AgentID      string `json:"agent_id,omitempty"`
	Origin       string `json:"origin"`
}

func (c Commit) statsKnown() bool { return c.Additions != nil && c.Deletions != nil }

type Merge struct {
	squash       bool
	baseSHA      string
	StatsSource  string `json:"stats_source"`
	sourceTip    string
	Number       int       `json:"number"`
	Title        string    `json:"title"`
	CreatedAt    time.Time `json:"pr_created_at,omitempty"`
	MergedAt     time.Time `json:"merged_at,omitempty"`
	SHA          string    `json:"sha"`
	Author       string    `json:"author"`
	Attribution  string    `json:"attribution"`
	AgentName    string    `json:"agent_name,omitempty"`
	AgentID      string    `json:"agent_id,omitempty"`
	Additions    *int      `json:"additions"`
	Deletions    *int      `json:"deletions"`
	TargetBranch string    `json:"-"`
	Branch       string    `json:"branch,omitempty"`
	Head         string    `json:"-"`
	Origin       string    `json:"origin"`
}
type File struct {
	ID         string `json:"id"`
	Path       string `json:"path"`
	OldPath    string `json:"old_path,omitempty"`
	Status     string `json:"status"`
	Additions  int    `json:"additions"`
	Deletions  int    `json:"deletions"`
	Binary     bool   `json:"binary"`
	Truncated  bool   `json:"truncated"`
	Patch      string `json:"-"`
	incomplete bool
}
type Detail struct {
	Commit  Commit
	Files   []File
	Partial bool
}
type History struct {
	Commits []Commit
	Merges  []Merge
	Partial bool
	// RefreshedAt is when this window's cached history was last read from the
	// code host; ObservedAt is when the cheapest commit check last confirmed it
	// unchanged. Both are filled by the server-side snapshot cache.
	RefreshedAt time.Time
	ObservedAt  time.Time
	// IdentityVersion marks that the archived rows carry the author email used
	// to match git authors to workspace members.
	IdentityVersion int
}

// LineCount is a commit's added and removed lines.
type LineCount struct {
	Additions int
	Deletions int
}

// StatsStore keeps line counts for commits. A host recomputes a commit's diff
// on every stats request and a large snapshot commit can take seconds, while a
// commit's own counts never change, so a store can answer forever.
type StatsStore interface {
	Known(ctx context.Context, shas []string) (map[string]LineCount, error)
	Save(ctx context.Context, counts map[string]LineCount) error
}

type Client struct {
	SSH                   *SSHReport
	Provider, Base, Token string
	// CacheScope names who may share a server-side activity cache row: "ws"
	// when the workspace's own credential answered the read, or a member id for
	// a read that used that member's personal binding.
	CacheScope string
	// ReadProject receives a provider-generated, project-relative GET path including its query.
	ReadProject func(context.Context, string) (*http.Response, error)
	// Stats, when set, supplies and keeps commit line counts across windows.
	Stats   StatsStore
	Archive CommitArchive
	// budget overrides how long a window waits for line counts. Zero selects
	// statBudget; tests set it short.
	budget time.Duration
}

func (c Client) statWait() time.Duration {
	if c.budget > 0 {
		return c.budget
	}
	return statBudget
}

var client = &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func Key(input string) string {
	sum := sha256.Sum256([]byte(input))
	return hex.EncodeToString(sum[:16])
}
func (c Client) get(ctx context.Context, path string) (*http.Response, error) {
	if c.Provider == "ssh" {
		return nil, ErrDenied
	}
	if c.ReadProject != nil {
		return c.ReadProject(ctx, path)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.Base+path, nil)
	if err != nil {
		return nil, ErrProvider
	}
	switch c.Provider {
	case "gitlab":
		req.Header.Set("PRIVATE-TOKEN", c.Token)
	case "github":
		if c.Token != "" {
			req.Header.Set("Authorization", "Bearer "+c.Token)
		}
	default:
		req.Header.Set("Authorization", "token "+c.Token)
	}
	res, err := client.Do(req)
	if errors.Is(err, context.DeadlineExceeded) {
		return nil, context.DeadlineExceeded
	}
	if err != nil {
		return nil, ErrProvider
	}
	return res, nil
}

func (c Client) read(ctx context.Context, path string, q url.Values) ([]byte, http.Header, error) {
	suffix := path
	if len(q) > 0 {
		suffix += "?" + q.Encode()
	}
	res, err := c.get(ctx, suffix)
	if err != nil {
		return nil, nil, err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 200:
	case 401, 403:
		if res.Header.Get("X-RateLimit-Remaining") == "0" {
			return nil, nil, ErrRate
		}
		return nil, nil, ErrDenied
	case 404:
		return nil, nil, ErrMissing
	case 429:
		return nil, nil, ErrRate
	case 409:
		if path == "/commits" && (c.Provider == "github" || c.Provider == "gitea" || c.Provider == "forgejo") {
			var info struct {
				Message string `json:"message"`
			}
			if json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&info) == nil && strings.Contains(strings.ToLower(info.Message), "repository is empty") {
				return nil, nil, errEmptyRepository
			}
		}
		fallthrough
	default:
		return nil, nil, ErrProvider
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxBody+1))
	if errors.Is(err, context.DeadlineExceeded) || err != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, nil, context.DeadlineExceeded
	}
	if err != nil {
		return nil, nil, ErrProvider
	}
	if len(data) > maxBody {
		return nil, nil, ErrLimited
	}
	return data, res.Header, nil
}
func (c Client) json(ctx context.Context, path string, q url.Values, v any) (http.Header, error) {
	b, h, err := c.read(ctx, path, q)
	if err != nil {
		return nil, err
	}
	if json.Unmarshal(b, v) != nil {
		return nil, ErrProvider
	}
	return h, nil
}
func (c Client) page(p int) url.Values {
	key := "per_page"
	if c.Provider == "gitea" || c.Provider == "forgejo" {
		key = "limit"
	}
	return url.Values{"page": {strconv.Itoa(p)}, key: {strconv.Itoa(providerPage)}}
}
func hasNext(header http.Header, count int) bool {
	if v := header.Get("Link"); v != "" {
		return strings.Contains(v, `rel="next"`)
	}
	if _, ok := header["X-Next-Page"]; ok {
		return header.Get("X-Next-Page") != ""
	}
	return count >= providerPage
}
func inside(t, since, until time.Time) bool { return !t.Before(since) && t.Before(until) }

const (
	// statBudget bounds how long one window waits for commit line counts. A
	// diff the host needs longer than this for is warmed in the background
	// instead of holding the board, so one snapshot commit cannot add seconds.
	statBudget      = 1200 * time.Millisecond
	statWarmBudget  = 2 * time.Minute
	statConcurrency = 8
)

// resolveCommitStats fills every commit's line count from the store and, for
// the rest, from the host in parallel.
func (c Client) resolveCommitStats(ctx context.Context, h *History) {
	missing := []string{}
	for _, v := range h.Commits {
		if !v.statsKnown() {
			missing = append(missing, v.SHA)
		}
	}
	if len(missing) == 0 {
		return
	}
	if c.Stats != nil {
		if known, err := c.Stats.Known(ctx, missing); err == nil && len(known) > 0 {
			applyStats(h, known)
			unresolved := make([]string, 0, len(missing))
			for _, sha := range missing {
				if _, ok := known[sha]; !ok {
					unresolved = append(unresolved, sha)
				}
			}
			missing = unresolved
		}
	}
	if len(missing) == 0 {
		return
	}
	found := c.readCommitStats(ctx, missing, c.statWait())
	applyStats(h, found)
	if c.Stats == nil {
		return
	}
	if len(found) > 0 {
		_ = c.Stats.Save(ctx, found)
	}
	// Whatever the budget cut short is still worth keeping: hand it to a
	// detached warm so the next load of this window needs no host read. The
	// commit's counts cannot change while it runs.
	if len(found) < len(missing) {
		pending := make([]string, 0, len(missing)-len(found))
		for _, sha := range missing {
			if _, ok := found[sha]; !ok {
				pending = append(pending, sha)
			}
		}
		go func() {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), statWarmBudget)
			defer cancel()
			if counts := c.readCommitStats(ctx, pending, statWarmBudget); len(counts) > 0 {
				_ = c.Stats.Save(ctx, counts)
			}
		}()
	}
}

// readCommitStats asks the host for one commit's counts each, in parallel,
// stopping at budget. An unreadable commit is left out rather than failing the
// window.
func (c Client) readCommitStats(ctx context.Context, shas []string, budget time.Duration) map[string]LineCount {
	out := map[string]LineCount{}
	var mu sync.Mutex
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	group, gctx := errgroup.WithContext(ctx)
	group.SetLimit(statConcurrency)
	for _, sha := range shas {
		group.Go(func() error {
			row, err := c.commitAt(gctx, sha)
			if err != nil || !row.statsKnown() {
				return nil
			}
			mu.Lock()
			out[sha] = LineCount{Additions: *row.Additions, Deletions: *row.Deletions}
			mu.Unlock()
			return nil
		})
	}
	_ = group.Wait()
	return out
}

func applyStats(h *History, counts map[string]LineCount) {
	for i := range h.Commits {
		v := &h.Commits[i]
		if v.statsKnown() {
			continue
		}
		if count, ok := counts[v.SHA]; ok {
			adds, dels := count.Additions, count.Deletions
			v.Additions, v.Deletions = &adds, &dels
		}
	}
}

func (c Client) History(ctx context.Context, since, until time.Time) (History, error) {
	h := History{Commits: []Commit{}, Merges: []Merge{}}
	if c.Provider == "ssh" {
		if c.SSH == nil {
			return h, ErrDenied
		}
		for _, row := range c.SSH.Commits {
			if inside(row.CommittedAt, since, until) {
				h.Commits = append(h.Commits, row)
			}
		}
		return h, nil
	}
	// Read the first commit page alone: an empty repository answers 409 there and
	// must not start a pull scan. The remaining commit pages and the merged pulls
	// are independent, so a board load waits on them together.
	first, next, err := c.commitPage(ctx, 1, since, until)
	if errors.Is(err, errEmptyRepository) {
		return h, nil
	}
	if err != nil {
		return h, err
	}
	var commitsPartial, mergesPartial bool
	group, gctx := errgroup.WithContext(ctx)
	group.Go(func() error {
		var err error
		h.Commits, commitsPartial, err = c.commitWindow(gctx, since, until, first, next)
		return err
	})
	group.Go(func() error {
		var err error
		h.Merges, mergesPartial, err = c.MergedPulls(gctx, since, until)
		return err
	})
	if err := group.Wait(); err != nil {
		return h, err
	}
	h.Partial = commitsPartial || mergesPartial
	// Line counts cost one diff per commit at the host. Resolve them from the
	// store first, then read only what is still unknown under a short budget.
	c.resolveCommitStats(ctx, &h)
	// Keep landing stats in this authorized request so a merge and its
	// commit row share the same immutable comparison and provider response.
	cached := map[string]Commit{}
	for _, v := range h.Commits {
		if v.statsKnown() {
			cached[v.SHA] = v
		}
	}
	stats, sctx := errgroup.WithContext(ctx)
	stats.SetLimit(8)
	for i := range h.Merges {
		stats.Go(func() error {
			// A merge whose diff the host will not serve keeps its counts
			// unknown; the window reports partial instead of failing.
			err := c.mergeStats(sctx, &h.Merges[i], cached)
			if errors.Is(err, ErrMissing) || errors.Is(err, ErrLimited) || errors.Is(err, context.DeadlineExceeded) {
				return nil
			}
			return err
		})
	}
	if err := stats.Wait(); err != nil {
		return h, err
	}
	for _, v := range h.Commits {
		if !v.statsKnown() {
			h.Partial = true
		}
	}
	for _, v := range h.Merges {
		if v.Additions == nil || v.Deletions == nil {
			h.Partial = true
		}
	}
	sort.SliceStable(h.Commits, func(i, j int) bool { return h.Commits[i].CommittedAt.After(h.Commits[j].CommittedAt) })
	sort.SliceStable(h.Merges, func(i, j int) bool { return h.Merges[i].MergedAt.After(h.Merges[j].MergedAt) })
	return h, nil
}

// commitPage reads one page of commits for the window. more reports whether the
// provider has another page.
func (c Client) commitPage(ctx context.Context, p int, since, until time.Time) (commits []Commit, more bool, err error) {
	return c.commitPageForBranch(ctx, p, since, until, "")
}

func (c Client) commitPageForBranch(ctx context.Context, p int, since, until time.Time, branch string) (commits []Commit, more bool, err error) {
	q := c.page(p)
	if branch != "" {
		if c.Provider == "gitlab" {
			q.Set("ref_name", branch)
		} else {
			q.Set("sha", branch)
		}
	}
	q.Set("since", since.Format(time.RFC3339Nano))
	q.Set("until", until.Format(time.RFC3339Nano))
	// A Gitea host diffs every commit in the page for stat=true, so one
	// 5M-line snapshot commit makes the whole listing take seconds. Counts are
	// read per commit afterwards (resolveCommitStats), where they are cached
	// and bounded. GitLab keeps it: its stats are already computed, and the
	// relay accepts this path only with them.
	if c.Provider == "gitea" || c.Provider == "forgejo" {
		q.Set("stat", "false")
		q.Set("files", "false")
		q.Set("verification", "false")
	} else {
		q.Set("stat", "true")
	}
	path := "/commits"
	if c.Provider == "gitlab" {
		path = "/repository/commits"
		q.Set("with_stats", "true")
	}
	var rows []wireCommit
	headers, err := c.json(ctx, path, q, &rows)
	if err != nil {
		return nil, false, err
	}
	if len(rows) > providerPage {
		return nil, false, ErrLimited
	}
	for _, r := range rows {
		v, err := r.commit(c.Provider)
		if err != nil {
			return nil, false, err
		}
		if inside(v.CommittedAt, since, until) {
			commits = append(commits, v)
		}
	}
	return commits, hasNext(headers, len(rows)), nil
}

// HeadCommit returns the newest commit in the window from a single provider
// page. The observer compares its revision with the archived one to decide
// whether a full refresh is needed.
func (c Client) HeadCommit(ctx context.Context, since, until time.Time) (Commit, bool, error) {
	if c.SSH != nil {
		return Commit{}, false, nil
	}
	rows, _, err := c.commitPage(ctx, 1, since, until)
	if err != nil {
		return Commit{}, false, err
	}
	if len(rows) == 0 {
		return Commit{}, false, nil
	}
	newest := rows[0]
	for _, row := range rows[1:] {
		if row.CommittedAt.After(newest.CommittedAt) {
			newest = row
		}
	}
	return newest, true, nil
}

// MergedPulls returns a bounded set of provider-confirmed merges. Gitea's
// commit-to-pull endpoint recognizes a landing SHA but may return 404 for
// intermediate commits, so a detail lookup can also use this candidate set.
func (c Client) MergedPulls(ctx context.Context, since, until time.Time) ([]Merge, bool, error) {
	if c.SSH != nil {
		return []Merge{}, false, nil
	}
	merges := []Merge{}
	numbers := map[int]bool{}
	partial := false
	for p := 1; p <= maxPages; p++ {
		q := c.page(p)
		q.Set("state", "closed")
		q.Set("sort", "recentupdate")
		path := "/pulls"
		switch c.Provider {
		case "github":
			q.Set("sort", "updated")
			q.Set("direction", "desc")
		case "gitlab":
			path = "/merge_requests"
			q.Set("state", "merged")
			q.Set("scope", "all")
			q.Set("updated_after", since.Format(time.RFC3339Nano))
			q.Set("order_by", "updated_at")
			q.Set("sort", "desc")
		}
		var rows []wireMerge
		headers, err := c.json(ctx, path, q, &rows)
		if err != nil {
			return nil, false, err
		}
		if len(rows) > providerPage {
			return nil, false, ErrLimited
		}
		for _, r := range rows {
			if c.Provider == "gitea" || c.Provider == "forgejo" {
				if !r.Merged {
					continue
				}
			}
			v := r.merge(c.Provider)
			if inside(v.MergedAt, since, until) && !numbers[v.Number] && v.Number > 0 {
				numbers[v.Number] = true
				merges = append(merges, v)
			}
		}
		if !hasNext(headers, len(rows)) || len(rows) > 0 && !rows[len(rows)-1].UpdatedAt.IsZero() && rows[len(rows)-1].UpdatedAt.Before(since) {
			break
		}
		if p == maxPages {
			partial = true
		}
	}
	return merges, partial, nil
}

// OpenPulls returns currently open merge requests for pipeline boards.
func (c Client) OpenPulls(ctx context.Context) ([]Merge, bool, error) {
	if c.SSH != nil {
		return []Merge{}, false, nil
	}
	merges := []Merge{}
	numbers := map[int]bool{}
	partial := false
	for p := 1; p <= maxPages; p++ {
		q := c.page(p)
		q.Set("state", "open")
		q.Set("sort", "recentupdate")
		path := "/pulls"
		switch c.Provider {
		case "github":
			q.Set("sort", "created")
			q.Set("direction", "desc")
		case "gitlab":
			path = "/merge_requests"
			q.Set("state", "opened")
			q.Set("scope", "all")
			q.Set("order_by", "created_at")
			q.Set("sort", "desc")
		}
		var rows []wireMerge
		headers, err := c.json(ctx, path, q, &rows)
		if err != nil {
			return nil, false, err
		}
		if len(rows) > providerPage {
			return nil, false, ErrLimited
		}
		for _, r := range rows {
			v := r.merge(c.Provider)
			if v.Number > 0 && !numbers[v.Number] {
				numbers[v.Number] = true
				merges = append(merges, v)
			}
		}
		if !hasNext(headers, len(rows)) {
			break
		}
		if p == maxPages {
			partial = true
		}
	}
	sort.SliceStable(merges, func(i, j int) bool {
		if merges[i].CreatedAt.Equal(merges[j].CreatedAt) {
			return merges[i].Number > merges[j].Number
		}
		return merges[i].CreatedAt.After(merges[j].CreatedAt)
	})
	return merges, partial, nil
}
