package handler

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/repoactivity"
)

func (h *Handler) RegisterRepositoryActivity(r chi.Router) {
	r.Get("/repository-activity", h.repositoryActivity)
	r.Get("/repository-activity/{repoId}", h.repositoryActivity)
	r.Get("/repository-activity/{repoId}/commits/{sha}", h.repositoryActivity)
	r.Get("/repository-activity/{repoId}/commits/{sha}/files/{fileId}", h.repositoryActivity)
}

type activityQuery struct {
	since, until time.Time
	page, size   int
	tz           string
	includeOpen  bool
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
		case "include_open":
			if detail {
				return a, false
			}
			a.includeOpen = s == "true" || s == "1"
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
	sources, ws, ok := h.activitySources(w, r.WithContext(ctx))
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
			hist, err := c.History(ctx, a.since, a.until)
			if err != nil {
				activityError(w, err)
				return
			}
			if err = h.attributeActivity(ctx, ws, c, &hist); err != nil {
				writeError(w, 500, "failed to read task provenance")
				return
			}
			view := activityOverview(hist, a)
			if a.includeOpen {
				open, partialOpen, err := c.OpenPulls(ctx)
				if err != nil {
					activityError(w, err)
					return
				}
				openHist := repoactivity.History{Merges: open, Partial: partialOpen}
				if err := h.attributeActivity(ctx, ws, c, &openHist); err != nil {
					writeError(w, 500, "failed to read task provenance")
					return
				}
				view["open_merges"] = openHist.Merges
				if partial, _ := view["partial"].(bool); partial || openHist.Partial {
					view["partial"] = true
				}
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
		d.Commit = history.Commits[0]
		files, more := activityPage(d.Files, a)
		writeJSON(w, 200, map[string]any{"commit": d.Commit, "files": files, "page": a.page, "per_page": a.size, "has_more": more, "partial": d.Partial || history.Partial})
		return
	}
	writeError(w, 404, "repository not found in workspace")
}
func activityID(s string) bool { return len(s) == 32 && strings.Trim(s, "0123456789abcdef") == "" }

type activityCounts struct {
	Commits         int  `json:"commits"`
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
}
type activityBucket struct {
	Date string `json:"date"`
	activityCounts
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

func activityOverview(hist repoactivity.History, a activityQuery) map[string]any {
	loc := activityLocation(a.tz)
	summary := emptyActivityCounts()
	contributors := map[string]*activityContributor{}
	days := map[string]*activityBucket{}
	record := func(merge bool, date time.Time, author, kind, agent, id string, adds, dels *int) {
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
		v := contributors[key]
		v.add(merge, adds, dels)
		v.Additions, v.Deletions = v.CommitAdditions, v.CommitDeletions
	}
	for _, v := range hist.Commits {
		record(false, v.CommittedAt, v.Author, v.Attribution, v.AgentName, v.AgentID, v.Additions, v.Deletions)
	}
	for _, v := range hist.Merges {
		record(true, v.MergedAt, v.Author, v.Attribution, v.AgentName, v.AgentID, v.Additions, v.Deletions)
	}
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
	buckets := make([]*activityBucket, 0, len(days))
	for _, d := range days {
		buckets = append(buckets, d)
	}
	sort.Slice(buckets, func(i, j int) bool { return buckets[i].Date < buckets[j].Date })
	commits, more := activityPage(hist.Commits, a)
	merges, moreM := activityPage(hist.Merges, a)
	return map[string]any{"summary": summary, "contributors": people, "buckets": buckets, "commits": commits, "merges": merges, "page": a.page, "per_page": a.size, "has_more": more, "has_more_merges": moreM, "partial": hist.Partial}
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
