package handler

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Code volume for the workload board
//
// The roster's PR block only sees merges already linked to a task, which is
// empty in a workspace whose work lands on task branches long before anyone
// links a pull request. Code volume therefore comes from the repositories the
// workspace has connected: every commit and every merge in the window is
// attributed to the workspace member whose name or address matches its author,
// which is how a person ends up owning the code an agent wrote for them.
//
// What cannot be attributed is not guessed. A commit authored by a shared
// machine account (or by an agent's own git identity) belongs to nobody and is
// absent from every row; the repository's own activity page still shows it.
//
// The read is bounded and cached: a code host sweep costs round trips per page,
// and the board must stay responsive. Whatever answered inside the budget is
// folded in, and `code_status` tells the client whether the block is complete.

// Code status vocabulary for DashboardWorkloadResponse.CodeStatus.
const (
	// WorkloadCodeOK — every connected repository answered.
	WorkloadCodeOK = "ok"
	// WorkloadCodePartial — at least one repository answered, and at least one
	// did not or returned a history truncated at the provider page cap.
	WorkloadCodePartial = "partial"
	// WorkloadCodeUnavailable — repositories are connected but none could be read.
	WorkloadCodeUnavailable = "unavailable"
	// WorkloadCodeNone — the workspace has no connected repository at all.
	WorkloadCodeNone = "none"
)

// workloadCodeBudget bounds the whole code block so a slow code host delays the
// board for seconds, not for the length of a provider timeout.
const workloadCodeBudget = 8 * time.Second

// workloadCodeTotals is one member's authored volume in the window.
type workloadCodeTotals struct {
	commits   int64
	merges    int64
	additions int64
	deletions int64
	repos     map[string]struct{}
}

// listWorkloadCode folds every connected repository's window onto the members
// who authored it, keyed by user id, plus the status the client renders and how
// many connected repositories were actually readable.
func (h *Handler) listWorkloadCode(
	ctx context.Context,
	r *http.Request,
	wsID pgtype.UUID,
	member db.Member,
	since, until time.Time,
) (map[string]*workloadCodeTotals, string, int, int) {
	sources, err := h.activitySourcesFor(ctx, r, wsID, member)
	if err != nil {
		return nil, WorkloadCodeUnavailable, 0, 0
	}
	if len(sources) == 0 {
		return nil, WorkloadCodeNone, 0, 0
	}
	connected := len(sources)
	ready := make([]repositorySource, 0, len(sources))
	for _, source := range sources {
		if source.Status == "ready" {
			ready = append(ready, source)
		}
	}
	if len(ready) == 0 {
		return nil, WorkloadCodeUnavailable, connected, 0
	}
	owners, err := h.workloadCodeOwners(ctx, wsID)
	if err != nil {
		return nil, WorkloadCodeUnavailable, connected, 0
	}

	ctx, cancel := context.WithTimeout(ctx, workloadCodeBudget)
	defer cancel()

	var mu sync.Mutex
	totals := map[string]*workloadCodeTotals{}
	answered := 0
	truncated := false
	var group sync.WaitGroup
	for _, source := range ready {
		source := source
		group.Add(1)
		go func() {
			defer group.Done()
			folded, partial, failed := h.loadRepositoryCode(ctx, wsID, member, source, since, until, owners)
			mu.Lock()
			defer mu.Unlock()
			if failed {
				return
			}
			answered++
			truncated = truncated || partial
			for userID, row := range folded {
				current := totals[userID]
				if current == nil {
					current = &workloadCodeTotals{repos: map[string]struct{}{}}
					totals[userID] = current
				}
				current.commits += row.commits
				current.merges += row.merges
				current.additions += row.additions
				current.deletions += row.deletions
				for name := range row.repos {
					current.repos[name] = struct{}{}
				}
			}
		}()
	}
	group.Wait()

	status := workloadCodeStatus(connected, len(ready), answered, truncated)
	if status == WorkloadCodeUnavailable {
		return nil, status, connected, 0
	}
	return totals, status, connected, answered
}

// workloadCodeStatus grades a sweep of the connected repositories. A connected
// repository the board could not even start reading is as much a gap as one
// that timed out: the totals cover fewer repositories than the workspace
// connected, so the block is partial rather than complete. So is a repository
// whose history stopped at the provider page cap.
func workloadCodeStatus(connected, ready, answered int, truncated bool) string {
	switch {
	case answered == ready && answered == connected && !truncated:
		return WorkloadCodeOK
	case answered > 0:
		return WorkloadCodePartial
	default:
		return WorkloadCodeUnavailable
	}
}

// loadRepositoryCode reads one repository and folds its commits and merges onto
// members. `failed` distinguishes "the code host did not answer" from "nobody
// in this repository matched a member", which is a legitimate zero. `partial`
// reports a history cut off at the provider page cap, so the totals undercount.
func (h *Handler) loadRepositoryCode(
	ctx context.Context,
	wsID pgtype.UUID,
	member db.Member,
	source repositorySource,
	since, until time.Time,
	owners map[string]string,
) (map[string]*workloadCodeTotals, bool, bool) {
	client, done, err := h.activityClient(ctx, source)
	if err != nil {
		return nil, false, true
	}
	defer done()
	client.Stats = activityStatsStore{h: h, repoID: source.ID}
	if h.DB != nil && member.UserID.Valid {
		client.Archive = activityArchive{db: h.DB, ws: wsID, member: member.UserID, repo: source.ID}
	}
	codeSince, codeUntil := workloadCodeWindow(since, until)
	window := activityQuery{since: codeSince, until: codeUntil, page: 1, size: 100}
	history, err := h.cachedActivity(ctx, wsID, member, client.CacheID(source.ID), window, "workload", func() (repoactivity.History, error) {
		return client.History(ctx, window.since, window.until)
	})
	if err != nil {
		return nil, false, true
	}

	out := map[string]*workloadCodeTotals{}
	row := func(author string) *workloadCodeTotals {
		userID, ok := matchWorkloadOwner(owners, author)
		if !ok {
			return nil
		}
		current := out[userID]
		if current == nil {
			current = &workloadCodeTotals{repos: map[string]struct{}{}}
			out[userID] = current
		}
		current.repos[source.Name] = struct{}{}
		return current
	}
	// A merge commit usually also appears in the commit list, and its diff is
	// the same lines. Counting both would double a squash merge's volume, so
	// the merge's lines are only added when its SHA was not already counted as
	// a commit, and the merge itself is always counted as a merge.
	counted := make(map[string]struct{}, len(history.Commits))
	for index := range history.Commits {
		commit := &history.Commits[index]
		counted[commit.SHA] = struct{}{}
		target := row(commit.Author)
		if target == nil && commit.AuthorEmail != "" {
			target = row(commit.AuthorEmail)
		}
		if target == nil {
			continue
		}
		target.commits++
		if commit.Additions != nil {
			target.additions += int64(*commit.Additions)
		}
		if commit.Deletions != nil {
			target.deletions += int64(*commit.Deletions)
		}
	}
	for index := range history.Merges {
		merge := &history.Merges[index]
		target := row(merge.Author)
		if target == nil {
			continue
		}
		target.merges++
		if _, duplicate := counted[merge.SHA]; duplicate {
			continue
		}
		if merge.Additions != nil {
			target.additions += int64(*merge.Additions)
		}
		if merge.Deletions != nil {
			target.deletions += int64(*merge.Deletions)
		}
	}
	return out, history.Partial, false
}

// workloadCodeWindow widens the sweep's window to whole minutes. A window
// that ends "now" differs at nanosecond precision on every request, which
// keyed a fresh ActivityHistoryCache entry per load and re-read every
// repository from its code host each time. Rounding since down and until up
// lets loads within the same minute share one sweep; the SQL parts of the
// board keep the exact bounds.
func workloadCodeWindow(since, until time.Time) (time.Time, time.Time) {
	since = since.Truncate(time.Minute)
	if rounded := until.Truncate(time.Minute); !rounded.Equal(until) {
		until = rounded.Add(time.Minute)
	}
	return since, until
}

// workloadCodeOwners maps a normalized author identity to a member's user id.
// A name, an address and an address's local part all resolve, because a git
// author may carry any of the three; a key shared by two members is dropped
// rather than pinned on whichever row was read last.
func (h *Handler) workloadCodeOwners(ctx context.Context, wsID pgtype.UUID) (map[string]string, error) {
	rows, err := h.DB.Query(ctx, `
		SELECT m.user_id::text, u.name, u.email,
		       COALESCE(u.git_name, ''), COALESCE(u.git_email, ''), COALESCE(u.github_login, '')
		FROM member m
		JOIN "user" u ON u.id = m.user_id
		WHERE m.workspace_id = $1::uuid
	`, wsID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	owners := map[string]string{}
	ambiguous := map[string]struct{}{}
	for rows.Next() {
		var userID, name, email, gitName, gitEmail, githubLogin string
		if err := rows.Scan(&userID, &name, &email, &gitName, &gitEmail, &githubLogin); err != nil {
			return nil, err
		}
		keys := append(codeAuthorKeys(name, email), codeAuthorKeys(gitName, gitEmail)...)
		if login := normalizeCodeAuthor(githubLogin); login != "" {
			keys = append(keys, login)
		}
		for _, key := range keys {
			if previous, exists := owners[key]; exists && previous != userID {
				ambiguous[key] = struct{}{}
				continue
			}
			owners[key] = userID
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for key := range ambiguous {
		delete(owners, key)
	}
	return owners, nil
}

// matchWorkloadOwner resolves a git author to a member key, trying the full
// email, the name and the email local part, then a unique local-part prefix.
func matchWorkloadOwner(owners map[string]string, value string) (string, bool) {
	key := normalizeCodeAuthor(value)
	if key == "" {
		return "", false
	}
	if userID, ok := owners[key]; ok {
		return userID, true
	}
	local := key
	if cut, _, found := strings.Cut(key, "@"); found {
		local = cut
		if userID, ok := owners[local]; ok {
			return userID, true
		}
	}
	if len(local) < 3 {
		return "", false
	}
	matched := ""
	for candidate, userID := range owners {
		if !strings.HasPrefix(candidate, local) {
			continue
		}
		if matched != "" && matched != userID {
			return "", false
		}
		matched = userID
	}
	return matched, matched != ""
}

// codeAuthorKeys lists the normalized identities one member answers to.
func codeAuthorKeys(name, email string) []string {
	keys := make([]string, 0, 3)
	add := func(value string) {
		key := normalizeCodeAuthor(value)
		if key == "" {
			return
		}
		for _, existing := range keys {
			if existing == key {
				return
			}
		}
		keys = append(keys, key)
	}
	add(name)
	add(email)
	if local, _, found := strings.Cut(email, "@"); found {
		add(local)
	}
	return keys
}

// normalizeCodeAuthor folds a git identity to the form both sides compare on:
// trimmed, lowercased, with the inner spaces removed so "Liu Hao" and "liuhao"
// do not become two people.
func normalizeCodeAuthor(value string) string {
	trimmed := strings.ToLower(strings.TrimSpace(value))
	if trimmed == "" {
		return ""
	}
	trimmed = strings.NewReplacer(" ", "", "\t", "", "　", "").Replace(trimmed)
	return strings.TrimPrefix(trimmed, "@")
}
