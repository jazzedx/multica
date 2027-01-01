package platformusage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// BoardView is resolved once per request. Platform access extends the workspace
// selector, not private project membership or access to personal agents.
type BoardView struct {
	user, workspace pgtype.UUID
	platform        bool
	agents          []pgtype.UUID
}

type agentAccess func(context.Context, string, string, string, string) (map[string]struct{}, bool)

// NewBoardView reuses the same agent visibility check as the agent list. Only
// the viewer's memberships can give additional access to personal agents.
func NewBoardView(ctx context.Context, q *db.Queries, allowed agentAccess, user, workspace, role string, platform bool) (BoardView, error) {
	uid, err := util.ParseUUID(user)
	if err != nil {
		return BoardView{}, err
	}
	view := BoardView{user: uid, platform: platform, agents: []pgtype.UUID{}}
	roles := map[string]string{workspace: role}
	if platform {
		rows, err := q.ListUserWorkspaceRoles(ctx, uid)
		if err != nil {
			return BoardView{}, err
		}
		roles = make(map[string]string, len(rows))
		for _, row := range rows {
			roles[row.WorkspaceID.String()] = row.Role
		}
	} else {
		view.workspace, err = util.ParseUUID(workspace)
		if err != nil {
			return BoardView{}, err
		}
	}
	for id, memberRole := range roles {
		if memberRole == "guest" || memberRole == "" {
			continue
		}
		agents, ok := allowed(ctx, id, "member", user, memberRole)
		if !ok {
			return BoardView{}, errors.New("board agent visibility unavailable")
		}
		for agent := range agents {
			aid, err := util.ParseUUID(agent)
			if err != nil {
				return BoardView{}, err
			}
			view.agents = append(view.agents, aid)
		}
	}
	return view, nil
}

type viewKey struct{}

func (v BoardView) Context(ctx context.Context) context.Context {
	return context.WithValue(ctx, viewKey{}, v)
}

// Keep the same visible base rows for the generated overview queries and the
// delivery and collaboration queries. Inlining each relation lets PostgreSQL
// push the existing workspace, date, and pagination filters through the view.
// The wrapped statements are static, unqualified SELECTs. Only parameter
// positions are formatted here, with values bound separately by pgx.
//
// Project chats are personal, including a lead agent's main chat. A task
// needs access to both its own agent and the chat's agent. For a deleted
// document, only its run's originator can still see that discussion.
// Keep standalone contexts in sync with ResolveTaskScopeChecked.
const visibleRows = `
WITH board_viewer AS NOT MATERIALIZED (
  SELECT $%d::uuid AS user_id, $%d::uuid AS workspace_id,
         $%d::boolean AS platform, $%d::uuid[] AS agents, $%d::boolean AS totals
), workspace AS NOT MATERIALIZED (
  SELECT w.* FROM workspace w, board_viewer v
  WHERE v.user_id IS NOT NULL AND (v.platform OR w.id = v.workspace_id)
), project AS NOT MATERIALIZED (
  SELECT p.* FROM project p, board_viewer v
  WHERE (v.platform OR p.workspace_id = v.workspace_id)
    AND (p.visibility <> 'private' OR (p.id, p.workspace_id) IN (
      SELECT pm.project_id, pm.workspace_id FROM project_member pm
      JOIN member m ON m.workspace_id = pm.workspace_id AND m.user_id = pm.user_id
      WHERE pm.user_id = (SELECT user_id FROM board_viewer) AND m.role <> 'guest'
    ))
), board_projects AS MATERIALIZED (
  SELECT id, workspace_id FROM project
), issue AS NOT MATERIALIZED (
  SELECT i.* FROM issue i, board_viewer v
  WHERE (v.platform OR i.workspace_id = v.workspace_id)
    AND (i.project_id IS NULL OR (i.project_id, i.workspace_id) IN (SELECT id, workspace_id FROM board_projects))
), agent AS NOT MATERIALIZED (
  SELECT a.* FROM agent a, board_viewer v
  WHERE (v.platform OR a.workspace_id = v.workspace_id)
    AND (v.totals OR a.id = ANY(v.agents) OR (
      v.platform AND a.kind = 'user' AND a.permission_mode = 'public_to' AND (a.id, a.workspace_id) IN (
        SELECT t.agent_id, t.target_id FROM agent_invocation_target t WHERE t.target_type = 'workspace'
      )
    ))
), board_agents AS NOT MATERIALIZED (
  SELECT id, workspace_id FROM agent
), board_documents AS NOT MATERIALIZED (
  SELECT id, workspace_id, visibility, owner_id FROM doc
), doc AS NOT MATERIALIZED (
  SELECT d.* FROM board_documents d, board_viewer v
  WHERE (v.platform OR d.workspace_id = v.workspace_id)
    AND (d.visibility <> 'private' OR d.owner_id = v.user_id)
), chat_session AS NOT MATERIALIZED (
  SELECT c.* FROM chat_session c, board_viewer v
  WHERE (v.platform OR c.workspace_id = v.workspace_id)
    AND (v.totals OR (
      c.creator_id = v.user_id AND NOT c.is_project_channel
      AND (NOT c.is_project_main OR c.project_id IS NOT NULL)
      AND (c.agent_id, c.workspace_id) IN (SELECT id, workspace_id FROM board_agents)
    ))
    AND (c.project_id IS NULL OR (c.project_id, c.workspace_id) IN (SELECT id, workspace_id FROM board_projects))
), agent_task_queue AS NOT MATERIALIZED (
  SELECT t.* FROM agent_task_queue t JOIN board_agents a ON a.id = t.agent_id
  CROSS JOIN board_viewer v
  CROSS JOIN LATERAL (
    SELECT CASE WHEN t.context->'workbench'->>'type' = 'workbench_chat_turn'
      THEN t.context->'workbench' ELSE t.context END AS data
  ) ctx
  WHERE (t.issue_id IS NULL OR (t.issue_id, a.workspace_id) IN (SELECT id, workspace_id FROM issue))
    AND (t.chat_session_id IS NULL OR (t.chat_session_id, a.workspace_id) IN (
      SELECT c.id, c.workspace_id FROM chat_session c
    ))
    AND (t.doc_id IS NULL OR (
      t.context->>'type' = 'doc_comment' AND t.context->>'workspace_id' = a.workspace_id::text
      AND ((t.doc_id, a.workspace_id) IN (SELECT id, workspace_id FROM doc)
        OR (t.originator_user_id = v.user_id AND t.doc_id NOT IN (SELECT id FROM board_documents)))
    ))
    AND (t.autopilot_run_id IS NULL OR (t.autopilot_run_id, a.workspace_id) IN (
      SELECT r.id, ap.workspace_id FROM autopilot_run r JOIN autopilot ap ON ap.id = r.autopilot_id
      WHERE ap.project_id IS NULL OR (ap.project_id, ap.workspace_id) IN (SELECT id, workspace_id FROM board_projects)
    ))
    AND (v.totals OR t.issue_id IS NOT NULL OR t.chat_session_id IS NOT NULL
      OR t.autopilot_run_id IS NOT NULL OR t.doc_id IS NOT NULL OR (
        t.context->>'type' IN ('quick_create', 'workbench_assistant')
        AND t.context->>'workspace_id' = a.workspace_id::text
      ))
    AND (t.issue_id IS NOT NULL OR COALESCE(ctx.data->>'type', '') NOT IN ('workbench_assistant', 'workbench_chat_turn') OR (
      ctx.data->>'workspace_id' = a.workspace_id::text
      AND (v.totals OR ctx.data->>'requester_user_id' = v.user_id::text)
      AND (NULLIF(ctx.data->>'issue_id', '') IS NULL OR (ctx.data->>'issue_id', a.workspace_id) IN (
        SELECT id::text, workspace_id FROM issue
      ))
    ))
    AND (t.issue_id IS NOT NULL OR COALESCE(ctx.data->>'type', '') NOT IN ('quick_create', 'workbench_assistant', 'workbench_chat_turn') OR (
      (NULLIF(ctx.data->>'project_id', '') IS NULL OR (ctx.data->>'project_id', a.workspace_id) IN (
        SELECT id::text, workspace_id FROM board_projects
      )) AND (NULLIF(ctx.data->>'parent_issue_id', '') IS NULL OR (ctx.data->>'parent_issue_id', a.workspace_id) IN (
        SELECT id::text, workspace_id FROM issue
      ))
    ))
), task_message AS NOT MATERIALIZED (
  SELECT m.* FROM task_message m JOIN agent_task_queue t ON t.id = m.task_id
), activity_log AS NOT MATERIALIZED (
  SELECT l.* FROM activity_log l JOIN issue i ON i.id = l.issue_id AND i.workspace_id = l.workspace_id
), comment AS NOT MATERIALIZED (
  SELECT c.* FROM comment c JOIN issue i ON i.id = c.issue_id AND i.workspace_id = c.workspace_id
), task_usage_hourly AS NOT MATERIALIZED (
  SELECT h.* FROM task_usage_hourly h, board_viewer v
  WHERE (v.platform OR h.workspace_id = v.workspace_id)
    AND (v.totals OR (h.agent_id, h.workspace_id) IN (SELECT id, workspace_id FROM board_agents))
    AND (h.project_id IS NULL OR (h.project_id, h.workspace_id) IN (SELECT id, workspace_id FROM board_projects))
)
SELECT * FROM (
%s
) AS board_result`

type readError struct{ error }

func (e readError) Scan(...any) error { return e.error }

func visibleQuery(ctx context.Context, query string, args []any, totals bool) (string, []any, error) {
	view, _ := ctx.Value(viewKey{}).(BoardView)
	if !view.user.Valid || (!view.platform && !view.workspace.Valid) {
		return "", nil, errors.New("missing board visibility")
	}
	n := len(args)
	query = fmt.Sprintf(visibleRows, n+1, n+2, n+3, n+4, n+5, strings.TrimSuffix(strings.TrimSpace(query), ";"))
	return query, append(args, view.user, view.workspace, view.platform, view.agents, totals && view.platform), nil
}

type reader struct {
	db.DBTX
	totals bool
}

func Reader(q db.DBTX) reader { return reader{DBTX: q} }

// TotalsReader grants platform administrators aggregate counts, like Totals
// does for a statistics transaction.
func TotalsReader(q db.DBTX) reader { return reader{DBTX: q, totals: true} }

// ModelTotalsReader keeps historical usage in platform-level provider/model sums.
func ModelTotalsReader(q db.DBTX) reader { return reader{DBTX: q, totals: true} }

func (r reader) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	sql, args, err := visibleQuery(ctx, sql, args, r.totals)
	if err != nil {
		return nil, err
	}
	return r.DBTX.Query(ctx, sql, args...)
}
func (r reader) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	sql, args, err := visibleQuery(ctx, sql, args, r.totals)
	if err != nil {
		return readError{err}
	}
	return r.DBTX.QueryRow(ctx, sql, args...)
}

type readTx struct {
	pgx.Tx
	totals bool
}

// ReadMeasure applies the same view to each short, read-only statistics
// transaction. Correlated attribution queries can spend more time compiling
// visibility predicates than reading rows. Never change the pooled session.
func ReadMeasure[T any](ctx context.Context, tx pgx.Tx, query func(context.Context, pgx.Tx) ([]T, error)) ([]T, error) {
	if _, err := tx.Exec(ctx, "SET LOCAL jit = off"); err != nil {
		return nil, fmt.Errorf("prepare board measure: %w", err)
	}
	return query(ctx, readTx{Tx: tx})
}

// Totals grants platform administrators aggregate counts, never identifiers,
// agent names, or task details. All other viewers keep the same visibility.
func Totals(tx pgx.Tx) pgx.Tx {
	if t, ok := tx.(readTx); ok {
		t.totals = true
		return t
	}
	return readTx{Tx: tx}
}
func (t readTx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	return reader{t.Tx, t.totals}.Query(ctx, sql, args...)
}
func (t readTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	return reader{t.Tx, t.totals}.QueryRow(ctx, sql, args...)
}

// RecentMerges lists unlinked changes and changes with at least one visible
// issue in the same workspace. Apply visibility before the recency limit.
func RecentMerges(ctx context.Context, q db.DBTX, limit int, workspaceIDs []pgtype.UUID, since, now time.Time) (pgx.Rows, error) {
	return Reader(q).Query(ctx, `
SELECT pr.pr_number, pr.title, pr.pr_updated_at
FROM vcs_pull_request pr JOIN workspace w ON w.id = pr.workspace_id
WHERE pr.state = 'merged'
  AND ($2::uuid[] IS NULL OR pr.workspace_id = ANY($2))
  AND pr.pr_updated_at >= $3 AND pr.pr_updated_at < $4
  AND (
    NOT EXISTS (SELECT 1 FROM issue_vcs_pull_request link WHERE link.pull_request_id = pr.id)
    OR EXISTS (
      SELECT 1 FROM issue_vcs_pull_request link
      JOIN issue i ON i.id = link.issue_id AND i.workspace_id = pr.workspace_id
      WHERE link.pull_request_id = pr.id
    )
  )
ORDER BY pr.pr_updated_at DESC
LIMIT $1`, limit, workspaceIDs, since, now)
}

// Keep the issue filter independent of the outer agent row. Both role and
// status counts need each visible agent once, even for multiple matching runs.
// A nil filter includes agents without runs. An empty filter includes none.
const deliveryAgents = `
FROM agent a
WHERE a.kind = 'user' AND a.archived_at IS NULL
  AND ($1::uuid[] IS NULL OR a.id IN (
    SELECT t.agent_id FROM agent_task_queue t WHERE t.issue_id = ANY($1)
  ))`

func DeliveryAgentNames(ctx context.Context, q db.DBTX, issueIDs []pgtype.UUID) (pgx.Rows, error) {
	return Reader(q).Query(ctx, "SELECT a.id, a.name"+deliveryAgents, issueIDs)
}

func DeliveryAgentStatusCounts(ctx context.Context, q db.DBTX, issueIDs []pgtype.UUID) (pgx.Rows, error) {
	return Reader(q).Query(ctx, "SELECT a.status, count(*)::bigint"+deliveryAgents+" GROUP BY 1", issueIDs)
}
