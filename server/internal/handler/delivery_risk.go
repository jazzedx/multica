package handler

import (
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// Delivery risk kinds. One task can carry more than one kind (a blocked task
// that is also overdue), so the client receives the full list instead of
// having to guess which label to show.
const (
	deliveryRiskBlocked = "blocked"
	deliveryRiskOverdue = "overdue"
	deliveryRiskDueSoon = "due_soon"
)

// DeliveryRiskItem is one task in the risk and blocker section: an open task
// that is blocked, past its due date, or about to reach it. Only the fields a
// manager needs to triage it travel — title, project, owner, priority and due
// date — never the full issue record.
type DeliveryRiskItem struct {
	ID             string   `json:"id"`
	Identifier     string   `json:"identifier"`
	Title          string   `json:"title"`
	Status         string   `json:"status"`
	StatusCategory string   `json:"status_category"`
	Priority       string   `json:"priority"`
	PriorityWeight int64    `json:"priority_weight"`
	DueDate        *string  `json:"due_date"`
	ProjectID      *string  `json:"project_id"`
	ProjectTitle   string   `json:"project_title"`
	AssigneeType   *string  `json:"assignee_type"`
	AssigneeID     *string  `json:"assignee_id"`
	Kinds          []string `json:"kinds"`
	DaysOverdue    int      `json:"days_overdue"`
	DaysLeft       int      `json:"days_left"`
}

// deliveryRiskSQL lists every open task that carry at least one risk kind. The
// blocked test mirrors ListProjectDeliveryHealth (explicit blocked status, or a
// started task with an open effective blocker or blocked_by dependency) so the
// section and the project row count the same tasks. Unstarted tasks are never
// blocked: a todo task with a blocker edge is just waiting, not in progress.
//
// Tasks of archived projects are left out, like the projects themselves are
// left out of the delivery row list.
//
// $1 workspace, $2 today (viewer zone), $3 due-soon days, $4 terminal status
// keys, $5 hidden project ids, $6 optional project filter, $7 only tasks
// without a project.
var deliveryRiskSQL = `
WITH st AS (
    SELECT key, category FROM issue_status WHERE workspace_id = $1::uuid
), base AS MATERIALIZED (
    SELECT i.id, i.workspace_id, i.number, i.title, i.status, i.priority, i.due_date,
           i.project_id, i.assignee_type, i.assignee_id,
           ` + issueCategorySQL("i.status", "s.category") + ` AS category,
           (i.status = 'blocked') AS explicit_blocked
    FROM issue i
    LEFT JOIN st s ON s.key = i.status
    LEFT JOIN project ip ON ip.id = i.project_id AND ip.workspace_id = $1::uuid
    WHERE i.workspace_id = $1::uuid
      -- Archived projects are not rows on the delivery board, so their
      -- tasks are not its risks either.
      AND ip.archived_at IS NULL
      AND ($5::uuid[] IS NULL OR
           NOT (COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY($5::uuid[])))
      AND ($6::uuid IS NULL OR i.project_id = $6::uuid)
      AND (NOT $7::bool OR i.project_id IS NULL)
), blocked AS MATERIALIZED (
    SELECT b.issue_id
    FROM effective_issue_blocker b
    JOIN issue dep ON dep.id = b.blocker_issue_id AND dep.workspace_id = b.workspace_id
    JOIN base visible ON visible.id = b.issue_id AND visible.category = 'started'
    WHERE b.workspace_id = $1::uuid
      AND NOT (dep.status = ANY($4::text[]))
    UNION
    SELECT d.issue_id
    FROM issue_dependency d
    JOIN issue dep ON dep.id = d.depends_on_issue_id AND dep.workspace_id = $1::uuid
    JOIN base visible ON visible.id = d.issue_id AND visible.category = 'started'
    WHERE d.type = 'blocked_by'
      AND NOT (dep.status = ANY($4::text[]))
)
SELECT b.id::text,
       COALESCE(NULLIF(w.issue_prefix, ''), '') || '-' || b.number::text AS identifier,
       b.title, b.status, b.category, b.priority, b.due_date::text,
       b.project_id::text, COALESCE(p.title, ''),
       b.assignee_type, b.assignee_id::text,
       (b.explicit_blocked OR bl.issue_id IS NOT NULL) AS is_blocked,
       (b.due_date IS NOT NULL AND b.due_date < $2::date) AS overdue,
       (b.due_date IS NOT NULL AND b.due_date >= $2::date
        AND b.due_date <= ($2::date + $3::int)) AS due_soon
FROM base b
JOIN workspace w ON w.id = b.workspace_id
LEFT JOIN blocked bl ON bl.issue_id = b.id
LEFT JOIN project p ON p.id = b.project_id AND p.workspace_id = $1::uuid
WHERE b.category NOT IN ('done', 'closed')
  AND ((b.explicit_blocked OR bl.issue_id IS NOT NULL)
       OR (b.due_date IS NOT NULL AND b.due_date <= ($2::date + $3::int)))
ORDER BY (b.explicit_blocked OR bl.issue_id IS NOT NULL) DESC,
         (b.due_date IS NOT NULL AND b.due_date < $2::date) DESC,
         b.due_date ASC NULLS LAST,
         CASE b.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1
                         WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
         b.number DESC
`

// deliveryRiskItemLimit caps the task list the risk section receives. The
// per-project counts cover every risk task, so the badges stay exact when the
// list is cut. A variable so tests can lower it.
var deliveryRiskItemLimit = 200

// DeliveryRiskProjectCount is the number of risk tasks of each kind in one
// project, or among tasks without a project (ProjectID nil).
type DeliveryRiskProjectCount struct {
	ProjectID *string `json:"project_id"`
	Blocked   int     `json:"blocked"`
	Overdue   int     `json:"overdue"`
	DueSoon   int     `json:"due_soon"`
	Total     int     `json:"total"`
}

// ListDeliveryRisks serves GET /api/workspaces/{id}/delivery-risks: the tasks
// behind the delivery board's risk and blocker section, across every project
// the caller can see. The workspace-wide list is capped, so the optional
// project_id or no_project=true narrows it to one group: a project drawer can
// then list every task its counts promise.
func (h *Handler) ListDeliveryRisks(w http.ResponseWriter, r *http.Request) {
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	if _, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found"); !ok {
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}

	tz := h.resolveViewingTZ(r)
	today := dayWindowNow().In(loadViewingLocation(tz)).Format(time.DateOnly)
	if raw := strings.TrimSpace(r.URL.Query().Get("today")); raw != "" {
		parsed, err := time.Parse(time.DateOnly, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid today: expected YYYY-MM-DD")
			return
		}
		today = parsed.Format(time.DateOnly)
	}
	dueSoonDays := 3
	if raw := strings.TrimSpace(r.URL.Query().Get("due_soon_days")); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 0 || value > 30 {
			writeError(w, http.StatusBadRequest, "invalid due_soon_days: expected 0..30")
			return
		}
		dueSoonDays = value
	}

	project, ok := parseProjectIDParam(w, r)
	if !ok {
		return
	}
	noProject := false
	if raw := strings.TrimSpace(r.URL.Query().Get("no_project")); raw != "" {
		value, err := strconv.ParseBool(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid no_project: expected a boolean")
			return
		}
		noProject = value
	}
	if noProject && project.Valid {
		writeError(w, http.StatusBadRequest, "project_id and no_project are mutually exclusive")
		return
	}

	keys := h.projectStatusKeySets(r.Context(), wsUUID)
	rows, err := h.DB.Query(r.Context(), deliveryRiskSQL,
		wsUUID, today, dueSoonDays, keys.terminal, hidden.Param(), project, noProject)
	if err != nil {
		slog.Warn("list delivery risks failed", "workspace_id", workspaceID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to list delivery risks")
		return
	}
	defer rows.Close()

	todayDate, _ := time.Parse(time.DateOnly, today)
	items := make([]DeliveryRiskItem, 0, 32)
	total := 0
	counts := map[string]*DeliveryRiskProjectCount{}
	countOrder := []string{}
	for rows.Next() {
		var item DeliveryRiskItem
		var dueDate, projectID, assigneeType, assigneeID pgtype.Text
		var isBlocked, overdue, dueSoon bool
		if err := rows.Scan(
			&item.ID, &item.Identifier, &item.Title, &item.Status, &item.StatusCategory,
			&item.Priority, &dueDate, &projectID, &item.ProjectTitle,
			&assigneeType, &assigneeID, &isBlocked, &overdue, &dueSoon,
		); err != nil {
			slog.Warn("scan delivery risk failed", "error", err)
			writeError(w, http.StatusInternalServerError, "failed to list delivery risks")
			return
		}
		item.PriorityWeight = workloadPriorityWeight(item.Priority)
		item.DueDate = textToPtr(dueDate)
		item.ProjectID = textToPtr(projectID)
		item.AssigneeType = textToPtr(assigneeType)
		item.AssigneeID = textToPtr(assigneeID)
		item.Kinds = []string{}
		if isBlocked {
			item.Kinds = append(item.Kinds, deliveryRiskBlocked)
		}
		if item.DueDate != nil {
			if due, err := time.Parse(time.DateOnly, *item.DueDate); err == nil {
				days := int(todayDate.Sub(due).Hours() / 24)
				if overdue {
					item.Kinds = append(item.Kinds, deliveryRiskOverdue)
					item.DaysOverdue = days
				} else if dueSoon {
					item.Kinds = append(item.Kinds, deliveryRiskDueSoon)
					item.DaysLeft = -days
				}
			}
		}
		if len(item.Kinds) == 0 {
			continue
		}
		total++
		key := ""
		if item.ProjectID != nil {
			key = *item.ProjectID
		}
		count := counts[key]
		if count == nil {
			count = &DeliveryRiskProjectCount{ProjectID: item.ProjectID}
			counts[key] = count
			countOrder = append(countOrder, key)
		}
		count.Total++
		for _, kind := range item.Kinds {
			switch kind {
			case deliveryRiskBlocked:
				count.Blocked++
			case deliveryRiskOverdue:
				count.Overdue++
			case deliveryRiskDueSoon:
				count.DueSoon++
			}
		}
		if len(items) < deliveryRiskItemLimit {
			items = append(items, item)
		}
	}
	if err := rows.Err(); err != nil {
		slog.Warn("read delivery risks failed", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to list delivery risks")
		return
	}
	projectCounts := make([]DeliveryRiskProjectCount, 0, len(countOrder))
	for _, key := range countOrder {
		projectCounts = append(projectCounts, *counts[key])
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":          items,
		"total":          total,
		"truncated":      total > len(items),
		"project_counts": projectCounts,
		"today":          today,
		"due_soon_days":  dueSoonDays,
	})
}
