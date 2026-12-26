package handler

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) RegisterRepositoryActivity(r chi.Router) {
	r.Get("/repository-activity/{repoId}/watch", h.repositoryWatch)
	r.Put("/repository-activity/{repoId}/watch", h.repositoryWatch)
	r.Get("/repository-activity", h.repositoryActivity)
	r.Get("/repository-activity/{repoId}", h.repositoryActivity)
	r.Get("/repository-activity/{repoId}/commits/{sha}", h.repositoryActivity)
	r.Get("/repository-activity/{repoId}/commits/{sha}/files/{fileId}", h.repositoryActivity)
	// Admin-configured Git author -> platform user bindings (VTX-438).
	r.Put("/repository-activity/author-bindings", h.SetRepositoryCodeAuthorBinding)
	r.Delete("/repository-activity/author-bindings", h.ClearRepositoryCodeAuthorBinding)
}

type activityQuery struct {
	since, until time.Time
	page, size   int
	tz           string
	includeOpen  bool
	// openOnly answers just the open-pull section, and mergesOnly just the
	// merged pulls of a window. A pipeline board needs both next to its main
	// window; asking for them alone keeps those companion reads to one provider
	// page each instead of a second full sweep.
	openOnly, mergesOnly bool
}

func parseActivityQuery(q url.Values, detail bool, now time.Time) (activityQuery, bool) {
	a := activityQuery{until: now.UTC(), page: 1, size: 20}
	if detail {
		a.size = 30
	}
	for key, vals := range q {
		if len(vals) != 1 {
			return a, false
		}
		s := vals[0]
		switch key {
		case "page", "per_page":
			n, err := strconv.Atoi(s)
			if err != nil || n < 1 || n > 10000 {
				return a, false
			}
			if key == "page" {
				a.page = n
			} else {
				if n > 100 {
					return a, false
				}
				a.size = n
			}
		case "since", "until":
			if detail {
				return a, false
			}
			t, err := time.Parse(time.RFC3339, s)
			if err != nil {
				return a, false
			}
			if key == "until" {
				a.until = t.UTC()
			} else {
				a.since = t.UTC()
			}
		case "tz":
			if detail {
				return a, false
			}
			a.tz = s
		case "include_open", "open_only", "merges_only":
			if detail {
				return a, false
			}
			on := s == "true" || s == "1"
			switch key {
			case "include_open":
				a.includeOpen = on
			case "open_only":
				a.openOnly = on
			default:
				a.mergesOnly = on
			}
		default:
			return a, false
		}
	}
	if a.since.IsZero() {
		a.since = a.until.Add(-7 * 24 * time.Hour)
	}
	return a, a.since.Before(a.until) && a.until.Sub(a.since) <= 366*24*time.Hour
}
func activityPage[T any](values []T, a activityQuery) ([]T, bool) {
	start := min((a.page-1)*a.size, len(values))
	end := min(start+a.size, len(values))
	return values[start:end], end < len(values)
}
func activityError(w http.ResponseWriter, err error) {
	code := 502
	switch {
	case errors.Is(err, repoactivity.ErrMissing):
		code = 404
	case errors.Is(err, errActivityRelayOffline), errors.Is(err, errActivityRelayHTTPS):
		code = 503
	case errors.Is(err, errActivityRelayTimeout):
		code = 504
	case errors.Is(err, errActivityRelayOperation):
		code = 502
	case errors.Is(err, errActivityRelayDenied), errors.Is(err, repoactivity.ErrDenied):
		code = 403
	case errors.Is(err, repoactivity.ErrRate):
		code = 429
	case errors.Is(err, repoactivity.ErrLimited):
		code = 413
	case errors.Is(err, errActivityProvenance):
		code = 500
	case errors.Is(err, context.DeadlineExceeded):
		code = 504
	default:
		err = repoactivity.ErrProvider
	}
	writeError(w, code, err.Error())
}

func (h *Handler) repositoryActivity(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	repoID, sha, fileID := chi.URLParam(r, "repoId"), chi.URLParam(r, "sha"), chi.URLParam(r, "fileId")
	q, err := url.ParseQuery(r.URL.RawQuery)
	a, valid := parseActivityQuery(q, sha != "", time.Now())
	if err != nil || !valid || repoID == "" && len(q) > 0 || fileID != "" && len(q) > 0 {
		writeError(w, 400, "invalid repository activity query")
		return
	}
	if sha != "" && !repoactivity.SHA.MatchString(sha) {
		writeError(w, 400, "invalid commit hash")
		return
	}
	if fileID != "" && !activityID(fileID) || repoID != "" && !activityID(repoID) {
		writeError(w, 400, "invalid repository or file id")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 35*time.Second)
	defer cancel()
	sources, ws, member, ok := h.activitySources(w, r.WithContext(ctx))
	if !ok {
		return
	}
	if repoID == "" {
		writeJSON(w, 200, map[string]any{"repositories": sources})
		return
	}
	for _, s := range sources {
		if s.ID != repoID {
			continue
		}
		c, done, err := h.activityClient(ctx, s)
		if err != nil {
			activityError(w, err)
			return
		}
		defer done()
		if sha == "" {
			view, err := h.activityView(ctx, ws, member, s.ID, c, a)
			if err != nil {
				activityError(w, err)
				return
			}
			writeJSON(w, 200, view)
			return
		}
		d, err := c.Detail(ctx, sha)
		if err != nil {
			activityError(w, err)
			return
		}
		if fileID != "" {
			for _, f := range d.Files {
				if f.ID == fileID {
					writeJSON(w, 200, map[string]any{"file": f, "patch": f.Patch})
					return
				}
			}
			if d.Partial {
				activityError(w, repoactivity.ErrLimited)
			} else {
				writeError(w, 404, "changed file not found")
			}
			return
		}
		refs, err := c.Associated(ctx, sha)
		if err != nil {
			activityError(w, err)
			return
		}
		partial := false
		if len(refs) == 0 && (c.Provider == "gitea" || c.Provider == "forgejo") {
			refs, partial, err = c.MergedPulls(ctx, d.Commit.CommittedAt, time.Now().UTC().Add(time.Second))
			if err != nil {
				activityError(w, err)
				return
			}
		}
		history := repoactivity.History{Commits: []repoactivity.Commit{d.Commit}, Merges: refs, Partial: partial}
		if err := h.attributeActivity(ctx, ws, c, &history); err != nil {
			writeError(w, 500, "failed to read task provenance")
			return
		}
		if err := h.classifyActivityOrigin(ctx, ws, c, s.ID, d.Commit.CommittedAt.Add(-time.Hour), d.Commit.CommittedAt.Add(24*time.Hour), &history); err != nil {
			writeError(w, 500, "failed to read task provenance")
			return
		}
		d.Commit = history.Commits[0]
		files, more := activityPage(d.Files, a)
		writeJSON(w, 200, map[string]any{"commit": d.Commit, "files": files, "page": a.page, "per_page": a.size, "has_more": more, "partial": d.Partial || history.Partial})
		return
	}
	writeError(w, 404, "repository not found in workspace")
}
func activityID(s string) bool { return len(s) == 32 && strings.Trim(s, "0123456789abcdef") == "" }

var errActivityProvenance = errors.New("failed to read task provenance")

// activityView renders one repository window. A pipeline board asks for three
// shapes — the window, the window before it and the open pulls — and each loads
// once per TTL, so a page turn or an auto-refresh reuses the sweep instead of
// repeating it against the code host.
func (h *Handler) activityView(ctx context.Context, ws pgtype.UUID, member db.Member, repoID string, c repoactivity.Client, a activityQuery) (map[string]any, error) {
	// Key the window on whole local days so every page open through the day
	// reuses the same hourly-refreshed snapshot instead of asking the code
	// host again for a window that ends at "now".
	a.since, a.until = activityCacheWindow(a.since, a.until, activityLocation(a.tz))
	// Commit line counts survive restarts and replicas here: a host diff that
	// costs seconds is paid once for that commit, not on every board load.
	c.Stats = activityStatsStore{h: h, repoID: repoID}
	archive := activityArchive{db: h.DB, ws: ws, member: member.UserID, repo: repoID}
	if h.DB != nil && member.UserID.Valid {
		c.Archive = archive
	}
	loadHistory := func(ctx context.Context) (repoactivity.History, error) {
		hist, err := c.History(ctx, a.since, a.until)
		if err != nil {
			return hist, err
		}
		if h.DB != nil {
			if err := archive.markUpstream(ctx, hist.Commits); err != nil {
				return hist, errActivityProvenance
			}
		}
		if err := h.attributeActivity(ctx, ws, c, &hist); err != nil {
			return hist, errActivityProvenance
		}
		if err := h.classifyActivityOrigin(ctx, ws, c, repoID, a.since, a.until, &hist); err != nil {
			return hist, errActivityProvenance
		}
		return hist, nil
	}
	loadOpen := func(ctx context.Context) (repoactivity.History, error) {
		merges, partial, err := c.OpenPulls(ctx)
		hist := repoactivity.History{Merges: merges, Partial: partial}
		if err != nil {
			return hist, err
		}
		if err := h.attributeActivity(ctx, ws, c, &hist); err != nil {
			return hist, errActivityProvenance
		}
		if err := h.classifyActivityOrigin(ctx, ws, c, repoID, a.since, a.until, &hist); err != nil {
			return hist, errActivityProvenance
		}
		return hist, nil
	}
	if a.openOnly {
		open, err := h.cachedRepositoryActivity(ctx, ws, member, repoID, c.CacheScope, a, "open", func() (repoactivity.History, error) {
			return loadOpen(ctx)
		})
		if err != nil {
			return nil, err
		}
		view := activityOverview(open, a)
		h.attachCodeAuthorPlatformUsers(ctx, ws, view)
		return view, nil
	}
	if a.mergesOnly {
		// The prior-window comparison reads merge timings only, so it skips the
		// commit sweep and the provenance query; the merges still carry their
		// origin, from the landing hash alone.
		hist, err := h.cachedRepositoryActivity(ctx, ws, member, repoID, c.CacheScope, a, "merges", func() (repoactivity.History, error) {
			merges, partial, err := c.MergedPulls(ctx, a.since, a.until)
			hist := repoactivity.History{Merges: merges, Partial: partial}
			if err != nil {
				return hist, err
			}
			if err := h.classifyActivityOrigin(ctx, ws, c, repoID, a.since, a.until, &hist); err != nil {
				return hist, errActivityProvenance
			}
			return hist, nil
		})
		if err != nil {
			return nil, err
		}
		view := activityOverview(hist, a)
		h.attachCodeAuthorPlatformUsers(ctx, ws, view)
		return view, nil
	}
	var hist, open repoactivity.History
	var err, openErr error
	if a.includeOpen {
		// The open section rides along with the window, so both reads overlap.
		// They share no data and the window is what the board is for, so the
		// companion must not cancel it: a plain wait group keeps both reads on
		// the request's own context, and the open failure lands in `partial`
		// below. A cache-cold board load has both reads in flight at once, and
		// cancelling the window there would blank the board on the first load
		// even though the window itself was readable (VTX-110).
		var reads sync.WaitGroup
		reads.Add(2)
		go func() {
			defer reads.Done()
			hist, err = h.cachedRepositoryActivity(ctx, ws, member, repoID, c.CacheScope, a, "history", func() (repoactivity.History, error) {
				return loadHistory(ctx)
			})
		}()
		go func() {
			defer reads.Done()
			open, openErr = h.cachedRepositoryActivity(ctx, ws, member, repoID, c.CacheScope, a, "open", func() (repoactivity.History, error) {
				return loadOpen(ctx)
			})
		}()
		reads.Wait()
	} else {
		hist, err = h.cachedRepositoryActivity(ctx, ws, member, repoID, c.CacheScope, a, "history", func() (repoactivity.History, error) {
			return loadHistory(ctx)
		})
	}
	if err != nil {
		return nil, err
	}
	view := activityOverview(hist, a)
	h.attachCodeAuthorPlatformUsers(ctx, ws, view)
	if a.includeOpen {
		// The open-pull section is a companion read: a station that does not
		// serve it (or a code host that refuses it) must not blank the whole
		// board, which has already paid for the window above.
		if openErr != nil {
			view["partial"] = true
			return view, nil
		}
		view["open_merges"] = open.Merges
		if partial, _ := view["partial"].(bool); partial || open.Partial {
			view["partial"] = true
		}
	}
	return view, nil
}

// cachedActivity scopes a cache key to the member, because a personal code-host
// binding can make the same repository readable for one member and not another.
func (h *Handler) cachedActivity(ctx context.Context, ws pgtype.UUID, member db.Member, repoID string, a activityQuery, kind string, load func() (repoactivity.History, error)) (repoactivity.History, error) {
	key := strings.Join([]string{
		uuidToString(ws), uuidToString(member.UserID), repoID, kind,
		a.since.UTC().Format(time.RFC3339Nano), a.until.UTC().Format(time.RFC3339Nano),
	}, "|")
	return h.ActivityHistoryCache.History(ctx, key, load)
}

// activityStatsStore keeps line counts for one repository source. Commit
// counts never change, so an entry is written once and read by every later
// window that contains the commit.
type activityStatsStore struct {
	h      *Handler
	repoID string
}

func (s activityStatsStore) Known(ctx context.Context, shas []string) (map[string]repoactivity.LineCount, error) {
	rows, err := s.h.Queries.ListRepositoryCommitStats(ctx, db.ListRepositoryCommitStatsParams{RepositoryID: s.repoID, Shas: shas})
	if err != nil {
		return nil, err
	}
	out := make(map[string]repoactivity.LineCount, len(rows))
	for _, row := range rows {
		out[row.Sha] = repoactivity.LineCount{Additions: int(row.Additions), Deletions: int(row.Deletions)}
	}
	return out, nil
}

func (s activityStatsStore) Save(ctx context.Context, counts map[string]repoactivity.LineCount) error {
	for sha, count := range counts {
		err := s.h.Queries.UpsertRepositoryCommitStats(ctx, db.UpsertRepositoryCommitStatsParams{
			RepositoryID: s.repoID,
			Sha:          sha,
			Additions:    int64(count.Additions),
			Deletions:    int64(count.Deletions),
		})
		if err != nil {
			return err
		}
	}
	return nil
}

type activityCounts struct {
	Commits         int  `json:"commits"`
	UpstreamCommits int  `json:"upstream_commits"`
	Merges          int  `json:"merges"`
	CommitAdditions *int `json:"commit_additions"`
	CommitDeletions *int `json:"commit_deletions"`
	MergeAdditions  *int `json:"merge_additions"`
	MergeDeletions  *int `json:"merge_deletions"`
}
type activityContributor struct {
	Name      string `json:"name"`
	ID        string `json:"agent_id,omitempty"`
	Kind      string `json:"kind"`
	Additions *int   `json:"additions"`
	Deletions *int   `json:"deletions"`
	activityCounts
	Origin activityOriginCounts `json:"origin"`
	// PlatformUser* is the workspace member a git author row resolves to
	// (VTX-438). PlatformMatch says whether an admin pinned it or a rule did.
	PlatformUserID   string `json:"platform_user_id,omitempty"`
	PlatformUserName string `json:"platform_user_name,omitempty"`
	PlatformMatch    string `json:"platform_match,omitempty"`
	// emails are the commit author addresses seen for this name, used only to
	// resolve the author to a member and never serialized.
	emails []string
}
type activityBucket struct {
	Date string `json:"date"`
	activityCounts
	Origin activityOriginCounts `json:"origin"`
}

func emptyActivityCounts() activityCounts {
	return activityCounts{CommitAdditions: new(int), CommitDeletions: new(int), MergeAdditions: new(int), MergeDeletions: new(int)}
}

func addActivityLines(total, lines *int) *int {
	if total == nil || lines == nil {
		return nil
	}
	*total += *lines
	return total
}

func (c *activityCounts) add(merge bool, adds, dels *int) {
	if merge {
		c.Merges++
		c.MergeAdditions = addActivityLines(c.MergeAdditions, adds)
		c.MergeDeletions = addActivityLines(c.MergeDeletions, dels)
	} else {
		c.Commits++
		c.CommitAdditions = addActivityLines(c.CommitAdditions, adds)
		c.CommitDeletions = addActivityLines(c.CommitDeletions, dels)
	}
}
func activityLocation(tz string) *time.Location {
	if tz == "" {
		return time.UTC
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return time.UTC
	}
	return loc
}

func sortedContributors(contributors map[string]*activityContributor) []*activityContributor {
	people := make([]*activityContributor, 0, len(contributors))
	for _, v := range contributors {
		people = append(people, v)
	}
	sort.Slice(people, func(i, j int) bool {
		x, y := people[i], people[j]
		if x.Commits+x.Merges != y.Commits+y.Merges {
			return x.Commits+x.Merges > y.Commits+y.Merges
		}
		if x.Name != y.Name {
			return x.Name < y.Name
		}
		if x.Kind != y.Kind {
			return x.Kind < y.Kind
		}
		return x.ID < y.ID
	})
	return people
}

// attachCodeAuthorPlatformUsers resolves each Git author row of an activity
// overview to the workspace member it belongs to (VTX-438): an admin's manual
// binding first, then the pinyin/email rule library. A failed read leaves the
// rows unmatched instead of failing the board.
func (h *Handler) attachCodeAuthorPlatformUsers(ctx context.Context, ws pgtype.UUID, view map[string]any) {
	if h == nil || h.DB == nil || view == nil {
		return
	}
	authors, _ := view["authors"].([]*activityContributor)
	if len(authors) == 0 {
		return
	}
	resolver, err := h.workspaceCodeAuthorResolver(ctx, ws)
	if err != nil {
		return
	}
	for _, author := range authors {
		if author == nil || author.Kind != "author" {
			continue
		}
		if match, ok := resolver.resolve(author.Name, author.emails...); ok {
			author.PlatformUserID = match.UserID
			author.PlatformUserName = match.UserName
			author.PlatformMatch = match.Match
		}
	}
}

func activityOverview(hist repoactivity.History, a activityQuery) map[string]any {
	loc := activityLocation(a.tz)
	summary := emptyActivityCounts()
	origins := activityOriginCounts{}
	contributors := map[string]*activityContributor{}
	// Preserve Git authorship independently of task or agent attribution.
	authors := map[string]*activityContributor{}
	days := map[string]*activityBucket{}
	// plain marks a row that is a plain commit (not a merge action); only such
	// rows that are not upstream count in the origin scope.
	record := func(merge, upstream, plain bool, origin string, date time.Time, author, kind, agent, id string, adds, dels *int) {
		summary.add(merge, adds, dels)
		day := date.In(loc).Format(time.DateOnly)
		if days[day] == nil {
			days[day] = &activityBucket{Date: day, activityCounts: emptyActivityCounts()}
		}
		days[day].add(merge, adds, dels)
		name := author
		if kind == "agent" {
			name = agent
		} else if kind == "unknown_agent" {
			name = ""
		}
		key := kind + "\x00" + id + "\x00" + name
		if contributors[key] == nil {
			contributors[key] = &activityContributor{Name: name, ID: id, Kind: kind, activityCounts: emptyActivityCounts()}
		}
		if authors[author] == nil {
			authors[author] = &activityContributor{Name: author, Kind: "author", activityCounts: emptyActivityCounts()}
		}
		if upstream {
			summary.UpstreamCommits++
			days[day].UpstreamCommits++
		}
		for _, v := range []*activityContributor{contributors[key], authors[author]} {
			v.add(merge, adds, dels)
			if upstream {
				v.UpstreamCommits++
			}
			v.Additions, v.Deletions = v.CommitAdditions, v.CommitDeletions
		}
		if plain && !upstream {
			origins.add(origin)
			days[day].Origin.add(origin)
			contributors[key].Origin.add(origin)
			authors[author].Origin.add(origin)
		}
	}
	for _, v := range hist.Commits {
		// A merge commit is listed with the commits but is a merge action, not
		// a commit in the origin scope; the board shows it with the merges.
		record(false, v.Upstream, len(v.Parents) <= 1, v.Origin, v.CommittedAt, v.Author, v.Attribution, v.AgentName, v.AgentID, v.Additions, v.Deletions)
	}
	for _, v := range hist.Merges {
		record(true, false, false, v.Origin, v.MergedAt, v.Author, v.Attribution, v.AgentName, v.AgentID, v.Additions, v.Deletions)
	}
	// Keep the commit author addresses beside the names so the platform user
	// resolution can use them; an address belongs to every row of its name.
	seenEmail := map[string]bool{}
	for _, v := range hist.Commits {
		if v.AuthorEmail == "" || authors[v.Author] == nil {
			continue
		}
		key := v.Author + "\x00" + normalizeCodeAuthor(v.AuthorEmail)
		if seenEmail[key] {
			continue
		}
		seenEmail[key] = true
		authors[v.Author].emails = append(authors[v.Author].emails, v.AuthorEmail)
	}
	buckets := make([]*activityBucket, 0, len(days))
	for _, d := range days {
		buckets = append(buckets, d)
	}
	sort.Slice(buckets, func(i, j int) bool { return buckets[i].Date < buckets[j].Date })
	commits, more := activityPage(hist.Commits, a)
	merges, moreM := activityPage(hist.Merges, a)
	view := map[string]any{"summary": summary, "origin": origins, "contributors": sortedContributors(contributors), "authors": sortedContributors(authors), "buckets": buckets, "commits": commits, "merges": merges, "page": a.page, "per_page": a.size, "has_more": more, "has_more_merges": moreM, "partial": hist.Partial}
	if !hist.RefreshedAt.IsZero() {
		view["refreshed_at"] = hist.RefreshedAt.UTC().Format(time.RFC3339)
	}
	if !hist.ObservedAt.IsZero() {
		view["observed_at"] = hist.ObservedAt.UTC().Format(time.RFC3339)
	}
	return view
}

// The daemon persists the branch it delivered. Only a task-specific branch carrying
// that task's own UUID suffix is useful evidence. A shared conversation branch, a
// fork with the same branch name, a source author, or a generic trailer is ambiguous.
func (h *Handler) attributeActivity(ctx context.Context, workspace pgtype.UUID, client repoactivity.Client, hist *repoactivity.History) error {
	branches := []string{}
	for _, m := range hist.Merges {
		if strings.HasPrefix(m.Branch, "agent/") && repoactivity.SHA.MatchString(m.Head) {
			branches = append(branches, m.Branch)
		}
	}
	type agent struct{ id, name string }
	agents := map[string]agent{}
	if len(branches) > 0 {
		rows, err := h.DB.Query(ctx, `SELECT t.branch_name, a.id::text, a.name FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id WHERE a.workspace_id=$1 AND t.branch_name=ANY($2::text[]) AND t.status='completed' AND right(t.branch_name,12)=right(replace(t.id::text,'-',''),12)`, workspace, branches)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var branch string
			var person agent
			if err := rows.Scan(&branch, &person.id, &person.name); err != nil {
				return err
			}
			if prev, ok := agents[branch]; ok && prev.id != person.id {
				person = agent{}
			}
			agents[branch] = person
		}
		if err = rows.Err(); err != nil {
			return err
		}
	}
	commits := map[string]*repoactivity.Commit{}
	for i := range hist.Commits {
		c := &hist.Commits[i]
		commits[c.SHA] = c
	}
	candidates := map[string]agent{}
	claim := func(sha string, p agent) {
		if prev, ok := candidates[sha]; ok && prev.id != p.id {
			p = agent{}
		}
		candidates[sha] = p
	}
	// Each extra PR scan has its own file-independent page cap. Keep the
	// overview usable if a large interval contains many task branches.
	const maxPullScans = 24
	scans := 0
	for i := range hist.Merges {
		m := &hist.Merges[i]
		p := agents[m.Branch]
		if p.id == "" {
			if c := commits[m.SHA]; c != nil && c.Attribution == "unknown_agent" {
				m.Attribution = "unknown_agent"
			}
			continue
		}
		m.Attribution, m.AgentID, m.AgentName = "agent", p.id, p.name
		claim(m.SHA, p)
		claim(m.Head, p)
		needsMembership := false
		for sha, c := range commits {
			if sha != m.SHA && sha != m.Head && c.Attribution == "unknown_agent" {
				needsMembership = true
				break
			}
		}
		if !needsMembership {
			continue
		}
		if scans >= maxPullScans {
			hist.Partial = true
			continue
		}
		scans++
		ids, partial, err := client.PullCommits(ctx, m.Number)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			hist.Partial = true
			continue
		}
		hist.Partial = hist.Partial || partial
		for _, sha := range ids {
			if c := commits[sha]; c != nil && c.Attribution == "unknown_agent" {
				claim(sha, p)
			}
		}
	}
	for sha, p := range candidates {
		if c := commits[sha]; c != nil && p.id != "" {
			c.Attribution, c.AgentID, c.AgentName = "agent", p.id, p.name
		}
	}
	return nil
}
