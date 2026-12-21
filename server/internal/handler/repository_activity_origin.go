package handler

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/repoactivity"
)

// classifyActivityOrigin sets Origin on every commit and merge row of a
// window (VTX-160). The evidence is the workspace's own agent tasks: the run
// window of each member's tasks, and the `git push` ranges their tool results
// echo. Expanding a range at the host is best effort (see ExpandPushes); only
// a failure to read the workspace's own rows fails the window.
func (h *Handler) classifyActivityOrigin(ctx context.Context, ws pgtype.UUID, client repoactivity.Client, repoID string, since, until time.Time, hist *repoactivity.History) error {
	var evidence repoactivity.OriginEvidence
	if h.DB != nil {
		var err error
		if evidence, err = h.activityOriginEvidence(ctx, ws, since, until); err != nil {
			slog.Warn("repository activity origin classification failed", "error", err)
			return err
		}
	}
	// Only a range whose task ran while something in this window was
	// committed can confirm a row; the others keep their tip without a
	// host read.
	stamps := make([]time.Time, 0, len(hist.Commits)+len(hist.Merges))
	for _, c := range hist.Commits {
		if !c.Upstream {
			stamps = append(stamps, c.CommittedAt)
		}
	}
	for _, m := range hist.Merges {
		if !m.MergedAt.IsZero() {
			stamps = append(stamps, m.MergedAt)
		}
	}
	client.ExpandPushes(ctx, repoID, evidence.Pushes, func(w repoactivity.TaskWindow) bool {
		for _, at := range stamps {
			if !at.Before(w.Start.Add(-time.Hour)) && !at.After(w.End.Add(time.Hour)) {
				return true
			}
		}
		return false
	})
	evidence.Apply(hist)
	return nil
}

// activityOriginEvidence reads the agent-task evidence of a window, with a
// day of margin so a task that started before the window or reported after
// it still counts. A task's window is indexed under the member who initiated
// it and under the agent's own name, because an agent may commit under
// either. A push echo is looked up by when the tool result was recorded; the
// task window it belongs to is what a commit's time is checked against. Only
// tasks of the workspace's own agents count.
func (h *Handler) activityOriginEvidence(ctx context.Context, ws pgtype.UUID, since, until time.Time) (repoactivity.OriginEvidence, error) {
	var evidence repoactivity.OriginEvidence
	// A task with neither an initiator nor an originator names nobody; the
	// empty name is dropped instead of failing the window.
	rows, err := h.DB.Query(ctx, `SELECT COALESCE(NULLIF(trim(u.name), ''), NULLIF(trim(o.name), ''), ''), a.name, t.started_at, COALESCE(t.completed_at, now())
		FROM agent_task_queue t
		JOIN agent a ON a.id = t.agent_id
		LEFT JOIN "user" u ON u.id = t.initiator_user_id
		LEFT JOIN "user" o ON o.id = t.originator_user_id
		WHERE a.workspace_id = $1 AND t.started_at IS NOT NULL
		  AND t.started_at <= $3 AND COALESCE(t.completed_at, now()) >= $2`, ws, since.Add(-24*time.Hour), until.Add(24*time.Hour))
	if err != nil {
		return evidence, err
	}
	defer rows.Close()
	for rows.Next() {
		var member, agent string
		var window repoactivity.TaskWindow
		if err := rows.Scan(&member, &agent, &window.Start, &window.End); err != nil {
			return evidence, err
		}
		evidence.AddWindow(member, window)
		evidence.AddWindow(agent, window)
	}
	if err := rows.Err(); err != nil {
		return evidence, err
	}
	// `git push` prints one line per ref it updated, so every match of the
	// tool output is one range. The LIKE tests cost far less than the regex
	// and keep it away from the tool results that cannot hold an echo.
	rows, err = h.DB.Query(ctx, `SELECT t.started_at, COALESCE(t.completed_at, now()), r.matches[1], r.matches[2]
		FROM task_message m
		JOIN agent_task_queue t ON t.id = m.task_id
		JOIN agent a ON a.id = t.agent_id
		CROSS JOIN LATERAL regexp_matches(m.output, $4, 'g') AS r(matches)
		WHERE a.workspace_id = $1 AND m.type = 'tool_result' AND t.started_at IS NOT NULL
		  AND t.started_at >= $2::timestamptz - interval '1 day' AND t.started_at <= $3::timestamptz + interval '1 day'
		  AND m.created_at >= $2::timestamptz - interval '1 day' AND m.created_at <= $3
		  AND m.output LIKE '%..%' AND m.output LIKE '%->%'`,
		ws, since, until, `([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})[[:space:]]+([[:alnum:]_./-]+)[[:space:]]+->`)
	if err != nil {
		return evidence, err
	}
	defer rows.Close()
	for rows.Next() {
		var window repoactivity.TaskWindow
		var old, new string
		if err := rows.Scan(&window.Start, &window.End, &old, &new); err != nil {
			return evidence, err
		}
		evidence.AddPush(old, new, window)
	}
	return evidence, rows.Err()
}

// activityOriginCounts counts in-scope commits (non-merge, non-upstream) by
// origin over the rows they summarize.
type activityOriginCounts struct {
	Scope           int `json:"scope"`
	Multica         int `json:"multica"`
	MulticaInferred int `json:"multica_inferred"`
	AiOutside       int `json:"ai_outside"`
	Other           int `json:"other"`
}

func (c *activityOriginCounts) add(origin string) {
	switch origin {
	case repoactivity.OriginMultica:
		c.Multica++
	case repoactivity.OriginMulticaInferred:
		c.MulticaInferred++
	case repoactivity.OriginAiOutside:
		c.AiOutside++
	case repoactivity.OriginOther:
		c.Other++
	default:
		return
	}
	c.Scope++
}
