package handler

import (
	"math"
	"net/http"
	"time"
)

// Workspace workload board
//
// GET /api/dashboard/workload answers one row per workspace member describing
// the output that member drove through the pipeline inside a window: the tasks
// they requested, the comments they wrote, the agent runs and tokens their work
// consumed, and the merges / code volume of the pull requests linked to it.
//
// Person attribution is `issue.requester_user_id` — the human a task answers
// to — never the agent that executed it. Agents are the workers; this board
// measures the people who drove them. A run whose issue has no requesting user
// belongs to nobody and is deliberately absent from every row rather than being
// folded onto whoever happened to be signed in.
//
// Window: `?days=N` (default 30, at most 365) opens exactly N calendar days,
// matching the per-agent dashboard rollups so the two boards side by side
// describe the same span. An explicit `?from=&to=` pair (RFC3339) overrides it
// so a weekly report can ask for one custom range; a malformed or inverted pair
// is a 400 rather than a silent fallback, because a report that quietly covers
// the wrong days is worse than one that fails.
//
// Code volume is optional: `github_pull_request` and `vcs_pull_request` are
// both unioned because a workspace may connect either host, and a deployment
// with no code host simply returns zeros.
//
// Access control is workspace membership only, the same contract as the other
// workspace-wide dashboard series. The response carries no agent dimension, so
// the private-agent fold those endpoints apply has nothing to hide here.
//
// Everything is counted from rows that exist. A person with no activity in the
// window still appears (the board is a roster, not a leaderboard of whoever
// happened to run), and every unmeasured metric is 0, never an estimate.

// DashboardWorkloadPerson is one member's output inside the window.
type DashboardWorkloadPerson struct {
	MemberID  string  `json:"member_id"`
	UserID    string  `json:"user_id"`
	Name      string  `json:"name"`
	AvatarURL *string `json:"avatar_url"`
	Role      string  `json:"role"`
	// Tasks this member requested in the window, and how they stand now.
	IssuesCreated int64 `json:"issues_created"`
	IssuesDone    int64 `json:"issues_done"`
	IssuesActive  int64 `json:"issues_active"`
	// Tasks assigned to this member (as a human assignee) in the window.
	IssuesAssigned int64 `json:"issues_assigned"`
	// Comments this member wrote across the workspace in the window.
	Comments int64 `json:"comments"`
	// Runs the member's tasks consumed, and the distinct agents that ran them.
	Runs          int64 `json:"runs"`
	RunsFailed    int64 `json:"runs_failed"`
	RunsSucceeded int64 `json:"runs_succeeded"`
	RunsCancelled int64 `json:"runs_cancelled"`
	RunsQueued    int64 `json:"runs_queued"`
	RunsRunning   int64 `json:"runs_running"`
	Agents        int64 `json:"agents"`
	// Wall-clock seconds the runs occupied.
	RunSeconds int64 `json:"run_seconds"`
	// Tokens and cost the runs spent.
	Tokens       int64 `json:"tokens"`
	CostUsdTicks int64 `json:"cost_usd_ticks"`
	// Merged pull requests linked to the member's tasks, and their diff size.
	PRsMerged int64 `json:"prs_merged"`
	Additions int64 `json:"additions"`
	Deletions int64 `json:"deletions"`
}

// DashboardWorkloadTotals counts a shared pull request only once across the roster.
type DashboardWorkloadTotals struct {
	Members        int64 `json:"members"`
	IssuesCreated  int64 `json:"issues_created"`
	IssuesDone     int64 `json:"issues_done"`
	IssuesActive   int64 `json:"issues_active"`
	IssuesAssigned int64 `json:"issues_assigned"`
	Comments       int64 `json:"comments"`
	Runs           int64 `json:"runs"`
	RunsFailed     int64 `json:"runs_failed"`
	RunsSucceeded  int64 `json:"runs_succeeded"`
	RunsCancelled  int64 `json:"runs_cancelled"`
	RunsQueued     int64 `json:"runs_queued"`
	RunsRunning    int64 `json:"runs_running"`
	RunSeconds     int64 `json:"run_seconds"`
	Tokens         int64 `json:"tokens"`
	CostUsdTicks   int64 `json:"cost_usd_ticks"`
	PRsMerged      int64 `json:"prs_merged"`
	Additions      int64 `json:"additions"`
	Deletions      int64 `json:"deletions"`
}

type DashboardWorkloadResponse struct {
	// RFC3339 bounds actually applied, so a client can label the window it got
	// rather than the one it asked for.
	From   string                    `json:"from"`
	To     string                    `json:"to"`
	Days   int                       `json:"days"`
	People []DashboardWorkloadPerson `json:"people"`
	Totals DashboardWorkloadTotals   `json:"totals"`
}

// workloadSQL is one round trip: every per-person aggregate is a CTE over the
// workspace, joined onto the roster at the end so a member with no rows still
// gets a zeroed entry. $1 workspace, $2 window start, $3 window end.
//
// `issue_status` resolves the status KEY to its CATEGORY; custom pipeline
// statuses (需求分析, 测试验收 …) are categories in that table, not built-ins.
// A key missing from the catalog falls back to the built-in mapping in
// categoryOf, which is why the join is LEFT and the CASE covers both.
const workloadSQL = `
WITH win AS (SELECT $2::timestamptz AS since, $3::timestamptz AS until),
st AS (
    SELECT key, category FROM issue_status WHERE workspace_id = $1::uuid
),
per_issue AS (
    SELECT i.requester_user_id AS user_id,
           count(*) AS created,
           count(*) FILTER (
               WHERE COALESCE(s.category,
                   CASE i.status
                       WHEN 'done' THEN 'done'
                       WHEN 'cancelled' THEN 'closed'
                       WHEN 'in_progress' THEN 'started'
                       WHEN 'in_review' THEN 'started'
                       WHEN 'blocked' THEN 'started'
                       ELSE 'unstarted'
                   END) = 'done'
           ) AS done,
           count(*) FILTER (
               WHERE COALESCE(s.category,
                   CASE i.status
                       WHEN 'done' THEN 'done'
                       WHEN 'cancelled' THEN 'closed'
                       WHEN 'in_progress' THEN 'started'
                       WHEN 'in_review' THEN 'started'
                       WHEN 'blocked' THEN 'started'
                       ELSE 'unstarted'
                   END) IN ('started', 'unstarted')
           ) AS active
    FROM issue i
    LEFT JOIN st s ON s.key = i.status
    CROSS JOIN win
    WHERE i.workspace_id = $1::uuid
      AND i.requester_user_id IS NOT NULL
      AND i.created_at >= win.since AND i.created_at < win.until
    GROUP BY 1
),
assigned AS (
    SELECT i.assignee_id AS user_id, count(*) AS n
    FROM issue i
    CROSS JOIN win
    WHERE i.workspace_id = $1::uuid
      AND i.assignee_type = 'member'
      AND i.assignee_id IS NOT NULL
      AND i.created_at >= win.since AND i.created_at < win.until
    GROUP BY 1
),
comments AS (
    SELECT c.author_id AS user_id, count(*) AS n
    FROM comment c
    CROSS JOIN win
    WHERE c.workspace_id = $1::uuid
      AND c.author_type = 'member'
      AND c.deleted_at IS NULL
      AND c.created_at >= win.since AND c.created_at < win.until
    GROUP BY 1
),
runs AS (
    SELECT i.requester_user_id AS user_id,
           count(*) AS n,
           count(*) FILTER (WHERE t.status = 'failed') AS failed,
           count(*) FILTER (WHERE t.status = 'completed') AS succeeded,
           count(*) FILTER (WHERE t.status = 'cancelled') AS cancelled,
           count(*) FILTER (WHERE t.status IN ('queued', 'deferred', 'waiting_local_directory')) AS queued,
           count(*) FILTER (WHERE t.status IN ('dispatched', 'running')) AS running,
           count(DISTINCT t.agent_id) AS agents,
           COALESCE(sum(EXTRACT(EPOCH FROM (t.completed_at - t.started_at)))
               FILTER (WHERE t.completed_at IS NOT NULL AND t.started_at IS NOT NULL), 0)::bigint AS seconds
    FROM agent_task_queue t
    JOIN issue i ON i.id = t.issue_id
    CROSS JOIN win
    WHERE i.workspace_id = $1::uuid
      AND i.requester_user_id IS NOT NULL
      AND t.created_at >= win.since AND t.created_at < win.until
    GROUP BY 1
),
tokens AS (
    SELECT i.requester_user_id AS user_id,
           COALESCE(sum(u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens), 0)::bigint AS tokens,
           COALESCE(sum(u.cost_usd_ticks), 0)::bigint AS cost
    FROM task_usage u
    JOIN agent_task_queue t ON t.id = u.task_id
    JOIN issue i ON i.id = t.issue_id
    CROSS JOIN win
    WHERE i.workspace_id = $1::uuid
      AND i.requester_user_id IS NOT NULL
      AND u.created_at >= win.since AND u.created_at < win.until
    GROUP BY 1
),
links AS (
    SELECT i.requester_user_id AS user_id, 'github' AS host, g.id AS pr_id, g.additions, g.deletions
    FROM github_pull_request g
    JOIN issue_pull_request ipr ON ipr.pull_request_id = g.id
    JOIN issue i ON i.id = ipr.issue_id AND i.workspace_id = g.workspace_id
    CROSS JOIN win
    WHERE g.workspace_id = $1::uuid
      AND g.merged_at >= win.since AND g.merged_at < win.until
    UNION ALL
    SELECT i.requester_user_id, 'vcs', v.id, v.additions, v.deletions
    FROM vcs_pull_request v
    JOIN issue_vcs_pull_request ivr ON ivr.pull_request_id = v.id
    JOIN issue i ON i.id = ivr.issue_id AND i.workspace_id = v.workspace_id
    CROSS JOIN win
    WHERE v.workspace_id = $1::uuid
      AND v.merged_at >= win.since AND v.merged_at < win.until
),
-- Project each change once per current member, and once for the whole roster.
-- Equal diff sizes on independent pull requests must not collapse together.
changes AS (
    SELECT l.user_id, l.host, l.pr_id, max(l.additions) AS additions, max(l.deletions) AS deletions
    FROM links l
    JOIN member m ON m.workspace_id = $1::uuid AND m.user_id = l.user_id
    GROUP BY GROUPING SETS ((l.user_id, l.host, l.pr_id), (l.host, l.pr_id))
),
merged_prs AS (
    SELECT user_id, count(*) AS merged, sum(additions) AS additions, sum(deletions) AS deletions
    FROM changes
    GROUP BY user_id
)
SELECT m.id::text,
       m.user_id::text,
       u.name,
       u.avatar_url,
       m.role,
       COALESCE(pi.created, 0)::bigint,
       COALESCE(pi.done, 0)::bigint,
       COALESCE(pi.active, 0)::bigint,
       COALESCE(a.n, 0)::bigint,
       COALESCE(c.n, 0)::bigint,
       COALESCE(r.n, 0)::bigint,
       COALESCE(r.failed, 0)::bigint,
       COALESCE(r.succeeded, 0)::bigint,
       COALESCE(r.cancelled, 0)::bigint,
       COALESCE(r.queued, 0)::bigint,
       COALESCE(r.running, 0)::bigint,
       COALESCE(r.agents, 0)::bigint,
       COALESCE(r.seconds, 0)::bigint,
       COALESCE(t.tokens, 0)::bigint,
       COALESCE(t.cost, 0)::bigint,
       COALESCE(p.merged, 0)::bigint,
       COALESCE(p.additions, 0)::bigint,
       COALESCE(p.deletions, 0)::bigint,
       COALESCE(team.merged, 0)::bigint,
       COALESCE(team.additions, 0)::bigint,
       COALESCE(team.deletions, 0)::bigint
FROM member m
JOIN "user" u ON u.id = m.user_id
LEFT JOIN per_issue pi ON pi.user_id = m.user_id
LEFT JOIN assigned a ON a.user_id = m.user_id
LEFT JOIN comments c ON c.user_id = m.user_id
LEFT JOIN runs r ON r.user_id = m.user_id
LEFT JOIN tokens t ON t.user_id = m.user_id
LEFT JOIN merged_prs p ON p.user_id = m.user_id
LEFT JOIN merged_prs team ON team.user_id IS NULL
WHERE m.workspace_id = $1::uuid
ORDER BY COALESCE(t.tokens, 0) DESC,
         COALESCE(pi.created, 0) DESC,
         COALESCE(r.n, 0) DESC,
         u.name ASC
`

// parseWorkloadWindow resolves the window this request asks for. An explicit
// from/to pair wins; otherwise it mirrors the per-agent rollups: exactly N
// calendar days ending now, cut at start-of-day in the viewer's zone.
func parseWorkloadWindow(r *http.Request, tzName string) (since, until time.Time, days int, ok bool) {
	q := r.URL.Query()
	fromRaw, toRaw := q.Get("from"), q.Get("to")
	if fromRaw != "" || toRaw != "" {
		if fromRaw == "" || toRaw == "" {
			return time.Time{}, time.Time{}, 0, false
		}
		from, err := time.Parse(time.RFC3339, fromRaw)
		if err != nil {
			return time.Time{}, time.Time{}, 0, false
		}
		to, err := time.Parse(time.RFC3339, toRaw)
		if err != nil || !to.After(from) {
			return time.Time{}, time.Time{}, 0, false
		}
		// A custom range is bounded by the same ceiling as `days`, so a
		// hand-crafted URL cannot scan years of history.
		if to.Sub(from) > time.Duration(maxDaysParam)*24*time.Hour {
			return time.Time{}, time.Time{}, 0, false
		}
		span := int(math.Ceil(to.Sub(from).Hours() / 24))
		if span < 1 {
			span = 1
		}
		return from.UTC(), to.UTC(), span, true
	}
	days = parseDaysParam(r, 30, maxDaysParam)
	loc := loadViewingLocation(tzName)
	now := dayWindowNow()
	return sinceFromDays(now, days-1, loc), now, days, true
}

// GetDashboardWorkload serves GET /api/dashboard/workload.
func (h *Handler) GetDashboardWorkload(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	if _, ok := h.workspaceMember(w, r, workspaceID); !ok {
		return
	}
	since, until, days, ok := parseWorkloadWindow(r, h.resolveViewingTZ(r))
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid workload window: pass days=1..365 or a from/to RFC3339 pair")
		return
	}

	var totals DashboardWorkloadTotals
	people, err := h.listWorkload(r, workspaceID, since, until, &totals)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load workload")
		return
	}

	resp := DashboardWorkloadResponse{
		From:   since.UTC().Format(time.RFC3339),
		To:     until.UTC().Format(time.RFC3339),
		Days:   days,
		People: people,
		Totals: totals,
	}
	resp.Totals.Members = int64(len(people))
	for _, person := range people {
		resp.Totals.IssuesCreated += person.IssuesCreated
		resp.Totals.IssuesDone += person.IssuesDone
		resp.Totals.IssuesActive += person.IssuesActive
		resp.Totals.IssuesAssigned += person.IssuesAssigned
		resp.Totals.Comments += person.Comments
		resp.Totals.Runs += person.Runs
		resp.Totals.RunsFailed += person.RunsFailed
		resp.Totals.RunsSucceeded += person.RunsSucceeded
		resp.Totals.RunsCancelled += person.RunsCancelled
		resp.Totals.RunsRunning += person.RunsRunning
		resp.Totals.RunsQueued += person.RunsQueued
		resp.Totals.RunSeconds += person.RunSeconds
		resp.Totals.Tokens += person.Tokens
		resp.Totals.CostUsdTicks += person.CostUsdTicks
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) listWorkload(r *http.Request, workspaceID string, since, until time.Time, totals *DashboardWorkloadTotals) ([]DashboardWorkloadPerson, error) {
	rows, err := h.DB.Query(r.Context(), workloadSQL, workspaceID, since, until)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	people := make([]DashboardWorkloadPerson, 0)
	for rows.Next() {
		var person DashboardWorkloadPerson
		if err := rows.Scan(
			&person.MemberID,
			&person.UserID,
			&person.Name,
			&person.AvatarURL,
			&person.Role,
			&person.IssuesCreated,
			&person.IssuesDone,
			&person.IssuesActive,
			&person.IssuesAssigned,
			&person.Comments,
			&person.Runs,
			&person.RunsFailed,
			&person.RunsSucceeded,
			&person.RunsCancelled,
			&person.RunsQueued,
			&person.RunsRunning,
			&person.Agents,
			&person.RunSeconds,
			&person.Tokens,
			&person.CostUsdTicks,
			&person.PRsMerged,
			&person.Additions,
			&person.Deletions,
			&totals.PRsMerged,
			&totals.Additions,
			&totals.Deletions,
		); err != nil {
			return nil, err
		}
		people = append(people, person)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return people, nil
}
