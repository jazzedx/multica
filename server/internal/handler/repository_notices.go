package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/inbox"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// Poll only subscribed repositories, using the workspace board credentials.
// The durable checkpoint overlaps recent results so late reports and server
// restarts do not require replaying every task.
func (h *Handler) RunRepositoryWatches(ctx context.Context) {
	ticker := time.NewTicker(90 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := h.pollWatches(ctx); err != nil && ctx.Err() == nil {
				slog.Warn("repository notification poll incomplete")
			}
		}
	}
}

// watchLookback bounds one catch-up after a long outage. Without it a source
// that could not be read for days would return as a burst of old notices.
const watchLookback = 24 * time.Hour

type watchJob struct {
	repo  string
	since time.Time
}

func (h *Handler) pollWatches(ctx context.Context) error {
	rows, err := h.DB.Query(ctx, `SELECT w.workspace_id,w.repository_id,min(greatest(w.updated_at,w.checked_at-interval '12 minutes'))
 FROM repository_watch w JOIN member m ON m.id=w.member_id AND m.workspace_id=w.workspace_id
 WHERE m.role IN ('member','admin','owner') AND (w.preference='on' OR (w.preference='auto' AND w.is_owner))
 GROUP BY w.workspace_id,w.repository_id ORDER BY min(w.checked_at)`)
	if err != nil {
		return err
	}
	jobs := map[pgtype.UUID][]watchJob{}
	var order []pgtype.UUID
	var ws pgtype.UUID
	var j watchJob
	_, err = pgx.ForEachRow(rows, []any{&ws, &j.repo, &j.since}, func() error {
		if _, ok := jobs[ws]; !ok {
			order = append(order, ws)
		}
		jobs[ws] = append(jobs[ws], j)
		return nil
	})
	if err != nil {
		return err
	}
	var last error
	for _, ws := range order {
		if err := h.pollWorkspaceWatches(ctx, ws, jobs[ws]); err != nil {
			last = err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	return last
}

// Task output is read once per workspace. Every repository then uses the time
// of that read as its checkpoint, so output that arrives while earlier
// repositories are still being polled stays inside the next window.
func (h *Handler) pollWorkspaceWatches(ctx context.Context, ws pgtype.UUID, jobs []watchJob) error {
	now := time.Now().UTC()
	oldest := now
	for i := range jobs {
		if limit := now.Add(-watchLookback); jobs[i].since.Before(limit) {
			jobs[i].since = limit
		}
		if jobs[i].since.Before(oldest) {
			oldest = jobs[i].since
		}
	}
	call, cancel := context.WithTimeout(ctx, 30*time.Second)
	pushes, err := h.reportedPushes(call, ws, oldest, now)
	cancel()
	if err != nil {
		return err
	}
	var last error
	for _, j := range jobs {
		if err := ctx.Err(); err != nil {
			return err
		}
		call, cancel := context.WithTimeout(ctx, 30*time.Second)
		if err := h.pollRepository(call, ws, j.repo, pushes, j.since, now); err != nil {
			last = err
		}
		cancel()
	}
	return last
}

func (h *Handler) pollRepository(ctx context.Context, ws pgtype.UUID, id string, pushes []watchPush, since, now time.Time) error {
	sources, err := h.workspaceActivitySources(ctx, ws)
	if err != nil {
		return err
	}
	for _, s := range sources {
		if s.ID != id {
			continue
		}
		if s.Provider == "ssh" {
			s.sshReport = repoactivity.LoadSSHReport(h.SSHActivityDir, id, time.Now().UTC())
		} else if s.boardTokenCiphertext != "" && !h.openBoardToken(&s) {
			return repoactivity.ErrDenied
		}
		if !s.sharedWatchSource() {
			return nil
		}
		s.Status = "ready"
		branches, err := h.followedBranches(ctx, ws, id)
		if err != nil {
			return err
		}
		client, closeClient, err := h.activityClient(ctx, s)
		if err != nil {
			return err
		}
		defer closeClient()
		events, err := h.confirmedChanges(ctx, ws, s, client, pushes, branches, since, now)
		if err != nil {
			return err
		}
		return h.sendRepositoryChanges(ctx, ws, s, events, now)
	}
	return nil
}

// followedBranches is the union of what this repository's active watchers
// follow. A push to any other branch is not worth a provider request.
func (h *Handler) followedBranches(ctx context.Context, ws pgtype.UUID, repo string) ([]string, error) {
	rows, err := h.DB.Query(ctx, `SELECT DISTINCT b FROM repository_watch w
 JOIN member m ON m.id=w.member_id AND m.workspace_id=w.workspace_id
 CROSS JOIN LATERAL unnest(w.branches) b
 WHERE w.workspace_id=$1 AND w.repository_id=$2 AND m.role IN ('member','admin','owner')
 AND (w.preference='on' OR (w.preference='auto' AND w.is_owner))`, ws, repo)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

func followsBranch(branches []string, branch string) bool {
	return slices.Contains(branches, "*") || slices.Contains(branches, branch)
}

type repositoryChange struct {
	issue       pgtype.UUID
	at          time.Time
	branch, sha string
}

// The remote is as the task printed it and may carry credentials. It is only
// compared in memory, never logged or stored.
type watchPush struct {
	issue               pgtype.UUID
	at                  time.Time
	remote, tip, branch string
}

// Git's ref update line: "old..new" for a fast-forward, or a "+" flag with
// "old...new" for a forced update. The closing note in parentheses is
// translated by git, so only its shape counts.
var watchPushLine = regexp.MustCompile(`^(?:[0-9a-f]{7,64}\.\.([0-9a-f]{7,64})[ \t]+[^ \t]+[ \t]+->[ \t]+([^ \t]+)|\+[ \t]+[0-9a-f]{7,64}\.\.\.([0-9a-f]{7,64})[ \t]+[^ \t]+[ \t]+->[ \t]+([^ \t]+)(?:[ \t]+\([^()]+\))?)$`)

func sameWatchRemote(remote *url.URL, raw string) bool {
	u, err := url.Parse(raw)
	if err == nil && (u.Scheme == "https" || u.Scheme == "http") {
		u.User = nil
		raw = u.String()
	}
	actual, ok := repositoryURL(raw)
	if !ok || remote == nil || remote.Path != actual.Path || remote.Hostname() != actual.Hostname() {
		return false
	}
	if remote.Scheme == actual.Scheme {
		return remote.Host == actual.Host && remote.User.String() == actual.User.String()
	}
	return (remote.Scheme == "ssh" || actual.Scheme == "ssh") && strings.Count(remote.Path, "/") > 1
}

// A tool result must name its remote and a successful ref update.
// Never persist output, a remote URL or credentials in an inbox item.
func watchPushes(output string, issue pgtype.UUID, at time.Time) []watchPush {
	var pushes []watchPush
	remote := ""
	for line := range strings.SplitSeq(output, "\n") {
		line = strings.TrimSpace(line)
		if raw, ok := strings.CutPrefix(line, "To "); ok {
			remote = raw
			continue
		}
		// A fetch prints the same kind of lines under "From".
		if strings.HasPrefix(line, "From ") {
			remote = ""
			continue
		}
		if remote == "" {
			continue
		}
		parts := watchPushLine.FindStringSubmatch(line)
		if parts == nil {
			continue
		}
		tip, branch := parts[1]+parts[3], parts[2]+parts[4]
		if branch != "*" && validWatchBranches([]string{branch}) {
			pushes = append(pushes, watchPush{issue, at, remote, tip, branch})
		}
	}
	return pushes
}

// Runs that finished this long before the window may still have had their last
// output uploaded inside it.
const watchUploadMargin = time.Hour

// The query picks the runs that can have written output in the window
// first, because task_message has no index on time. The status lists are spelled
// out so the partial indexes on active and on finished runs both apply, and
// OFFSET 0 keeps the message filter inside each run's own index range.
const reportedPushesSQL = `WITH runs AS (
 SELECT t.id,t.agent_id,t.issue_id,t.started_at FROM agent_task_queue t
 WHERE t.status IN ('dispatched','running','waiting_local_directory')
 UNION ALL
 SELECT t.id,t.agent_id,t.issue_id,t.started_at FROM agent_task_queue t
 WHERE t.status IN ('completed','failed','cancelled') AND t.completed_at >= $4
 UNION ALL
 SELECT t.id,t.agent_id,t.issue_id,t.started_at FROM agent_task_queue t
 WHERE t.status IN ('completed','failed','cancelled') AND t.completed_at IS NULL
)
SELECT r.issue_id,m.created_at,m.output FROM runs r
 JOIN agent a ON a.id=r.agent_id AND a.workspace_id=$1
 JOIN issue i ON i.id=r.issue_id AND i.workspace_id=a.workspace_id
 CROSS JOIN LATERAL (
  SELECT m.created_at,right(m.output,16384) AS output FROM task_message m
  WHERE m.task_id=r.id AND m.created_at >= r.started_at AND m.created_at >= $2 AND m.created_at < $3
  AND m.type='tool_result' AND m.output LIKE '%..%' AND m.output LIKE '%->%' AND m.output LIKE '%To %'
  OFFSET 0
 ) m
 WHERE r.started_at IS NOT NULL
 ORDER BY m.created_at`

func (h *Handler) reportedPushes(ctx context.Context, ws pgtype.UUID, since, until time.Time) ([]watchPush, error) {
	rows, err := h.DB.Query(ctx, reportedPushesSQL, ws, since, until, since.Add(-watchUploadMargin))
	if err != nil {
		return nil, err
	}
	var pushes []watchPush
	var issue pgtype.UUID
	var at time.Time
	var output string
	_, err = pgx.ForEachRow(rows, []any{&issue, &at, &output}, func() error {
		pushes = append(pushes, watchPushes(output, issue, at)...)
		return nil
	})
	return pushes, err
}

func (h *Handler) confirmedChanges(ctx context.Context, ws pgtype.UUID, s repositorySource, c repoactivity.Client, pushes []watchPush, branches []string, since, until time.Time) ([]repositoryChange, error) {
	var changes []repositoryChange
	pages := map[string][]repoactivity.Commit{}
	for _, p := range pushes {
		if p.at.Before(since) || !followsBranch(branches, p.branch) || !sameWatchRemote(s.remote, p.remote) {
			continue
		}
		key := p.branch
		if c.SSH != nil || c.ReadProject != nil {
			key = ""
		}
		commits, ok := pages[key]
		if !ok {
			var err error
			commits, err = c.WatchCommits(ctx, key, since.Add(-24*time.Hour), until.Add(time.Minute))
			// A named branch can be deleted between the push and this poll. That
			// must not hold back the rest of the repository. Without a branch
			// name the repository itself is unreadable, which stays an error.
			if err != nil && (key == "" || !errors.Is(err, repoactivity.ErrMissing)) {
				return nil, err
			}
			pages[key] = commits
		}
		full := ""
		for _, commit := range commits {
			if !strings.HasPrefix(commit.SHA, p.tip) || !repoactivity.SHA.MatchString(commit.SHA) {
				continue
			}
			if full != "" && full != commit.SHA {
				full = ""
				break
			}
			full = commit.SHA
		}
		if full != "" {
			changes = append(changes, repositoryChange{p.issue, p.at, p.branch, full})
		}
	}
	if c.SSH != nil {
		return changes, nil
	}
	merges, _, err := c.MergedPulls(ctx, since, until)
	if err != nil {
		return nil, err
	}
	for _, m := range merges {
		if !strings.HasPrefix(m.Branch, "agent/") || !repoactivity.SHA.MatchString(m.Head) || !repoactivity.SHA.MatchString(m.SHA) || m.TargetBranch == "" {
			continue
		}
		// Only a completed task's own unique branch in the same repository
		// qualifies. The activity reader strips branch identity for forks.
		var issue pgtype.UUID
		err = h.DB.QueryRow(ctx, `SELECT (array_agg(t.issue_id))[1] FROM agent_task_queue t
 JOIN agent a ON a.id=t.agent_id AND a.workspace_id=$1
 JOIN issue i ON i.id=t.issue_id AND i.workspace_id=a.workspace_id
 WHERE t.branch_name=$2 AND t.status='completed' AND right(t.branch_name,12)=right(replace(t.id::text,'-',''),12)
 HAVING count(*)=1`, ws, m.Branch).Scan(&issue)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		changes = append(changes, repositoryChange{issue, m.MergedAt, m.TargetBranch, m.SHA})
	}
	return changes, nil
}

func (h *Handler) sendRepositoryChanges(ctx context.Context, ws pgtype.UUID, s repositorySource, changes []repositoryChange, until time.Time) error {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	q := h.Queries.WithTx(tx)
	rows, err := tx.Query(ctx, `SELECT w.member_id,m.user_id,w.updated_at,w.branches,w.seen
 FROM repository_watch w JOIN member m ON m.id=w.member_id AND m.workspace_id=w.workspace_id
 JOIN "user" u ON u.id=m.user_id AND u.kind='human' AND u.deleted_at IS NULL
 WHERE w.workspace_id=$1 AND w.repository_id=$2 AND m.role IN ('member','admin','owner') AND w.updated_at<=$3
 AND (w.preference='on' OR (w.preference='auto' AND w.is_owner))
 ORDER BY w.member_id FOR UPDATE OF w`, ws, s.ID, until)
	if err != nil {
		return err
	}
	type recipient struct {
		member, uid    pgtype.UUID
		since          time.Time
		branches, seen []string
	}
	watchers, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (recipient, error) {
		var w recipient
		err := r.Scan(&w.member, &w.uid, &w.since, &w.branches, &w.seen)
		return w, err
	})
	if err != nil {
		return err
	}
	var deferred inbox.Deferred
	slices.SortFunc(changes, func(a, b repositoryChange) int { return a.at.Compare(b.at) })
	for _, w := range watchers {
		type group struct {
			issue  pgtype.UUID
			branch string
		}
		grouped := map[group][]string{}
		for _, e := range changes {
			if e.at.Before(w.since) || e.at.After(until) || !followsBranch(w.branches, e.branch) {
				continue
			}
			key := uuidToString(e.issue) + "/" + e.sha
			if slices.Contains(w.seen, key) {
				continue
			}
			w.seen = append(w.seen, key)
			g := group{e.issue, e.branch}
			grouped[g] = append(grouped[g], e.sha)
		}
		for g, shas := range grouped {
			member, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{WorkspaceID: ws, UserID: w.uid})
			if errors.Is(err, pgx.ErrNoRows) {
				continue
			}
			if err != nil {
				return err
			}
			if member.ID != w.member || projectaccess.IsGuestRole(member.Role) {
				continue
			}
			issue, err := q.GetIssueInWorkspaceWithoutDescription(ctx, db.GetIssueInWorkspaceWithoutDescriptionParams{WorkspaceID: ws, ID: g.issue})
			if errors.Is(err, pgx.ErrNoRows) {
				continue
			}
			if err != nil {
				return err
			}
			hidden, err := projectaccess.ForMember(ctx, q, member)
			if err != nil {
				return err
			}
			if !hidden.CanSeeProject(issue.ProjectID) {
				continue
			}
			muted, err := q.HasAncestorOptOut(ctx, db.HasAncestorOptOutParams{ID: g.issue, UserID: w.uid, UserType: "member"})
			if err != nil {
				return err
			}
			if muted {
				continue
			}
			details, err := json.Marshal(map[string]any{"repository_id": s.ID, "repository_name": s.Name, "branch": g.branch, "commits": strings.Join(shas, ",")})
			if err != nil {
				return err
			}
			_, _, err = inbox.Deliver(ctx, q, &deferred, inbox.Notification{Params: db.CreateInboxItemParams{ID: dbid.NewV7(), WorkspaceID: ws, RecipientType: "member", RecipientID: w.uid, IssueID: g.issue, Type: "repository_changed", Severity: "info", Title: issue.Title, Body: pgtype.Text{String: s.Name + " · " + g.branch, Valid: true}, Details: details}})
			if err != nil {
				return err
			}
		}
		if len(w.seen) > 512 {
			w.seen = w.seen[len(w.seen)-512:]
		}
		_, err = tx.Exec(ctx, `UPDATE repository_watch SET checked_at=greatest(checked_at,$4),seen=$5 WHERE workspace_id=$1 AND repository_id=$2 AND member_id=$3`, ws, s.ID, w.member, until, w.seen)
		if err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	deferred.Flush(h.Bus)
	return nil
}
