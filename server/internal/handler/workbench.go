package handler

import (
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Workbench counts deliberately overlap. A mention on a review contributes
// one row to "mine", whether or not it is also a long wait.
type workbenchCounts struct {
	All        int64 `json:"all"`
	Mine       int64 `json:"mine"`
	Review     int64 `json:"review"`
	Waiting    int64 `json:"waiting"`
	Stale      int64 `json:"stale"`
	Unassigned int64 `json:"unassigned"`
	Risk       int64 `json:"risk"`
	Overdue    int64 `json:"overdue"`
	DueSoon    int64 `json:"due_soon"`
	Trouble    int64 `json:"trouble"`
}

type workbenchIssue struct {
	ID               string  `json:"id"`
	Identifier       string  `json:"identifier"`
	Title            string  `json:"title"`
	Status           string  `json:"status"`
	ProjectID        *string `json:"project_id"`
	AssigneeType     *string `json:"assignee_type"`
	AssigneeID       *string `json:"assignee_id"`
	DueDate          *string `json:"due_date"`
	ParentIdentifier string  `json:"parent_identifier,omitempty"`
	ParentTitle      string  `json:"parent_title,omitempty"`
	Reason           string  `json:"reason"`
	Mentioned        bool    `json:"mentioned"`
	Review           bool    `json:"review"`
	Overdue          bool    `json:"overdue"`
	DueSoon          bool    `json:"due_soon"`
	Trouble          bool    `json:"trouble"`
	Stale            bool    `json:"stale"`
	WaitingSince     *string `json:"waiting_since"`
	LastActive       string  `json:"last_active"`
}

type workbenchResponse struct {
	GeneratedAt string           `json:"generated_at"`
	OldestWait  *string          `json:"oldest_wait"`
	Counts      workbenchCounts  `json:"counts"`
	Total       int64            `json:"total"`
	Items       []workbenchIssue `json:"items"`
}

func (h *Handler) parseWorkbenchFilters(w http.ResponseWriter, r *http.Request) (db.ListWorkbenchParams, bool) {
	q := r.URL.Query()
	p := db.ListWorkbenchParams{
		Scope: q.Get("scope"), Owner: q.Get("owner"),
		Search: strings.TrimSpace(q.Get("q")), PageSize: 25,
	}
	switch p.Scope {
	case "":
		p.Scope = "mine"
	case "mine", "all", "unassigned", "review", "waiting", "stale", "risk":
	default:
		writeError(w, http.StatusBadRequest, "invalid scope")
		return p, false
	}
	switch p.Owner {
	case "":
		p.Owner = "all"
	case "all", "member", "agent":
	default:
		writeError(w, http.StatusBadRequest, "invalid owner")
		return p, false
	}
	if !utf8.ValidString(p.Search) || utf8.RuneCountInString(p.Search) > 120 || strings.ContainsRune(p.Search, 0) {
		writeError(w, http.StatusBadRequest, "invalid search")
		return p, false
	}
	// Anchor the whole result to the viewer's calendar day, including
	// pagination requests that cross a UTC date boundary.
	day := q.Get("today")
	if !q.Has("today") {
		day = dayWindowNow().In(loadViewingLocation(h.resolveViewingTZ(r))).Format(time.DateOnly)
	}
	today, err := time.Parse(time.DateOnly, day)
	if err != nil || today.Year() < 1 {
		writeError(w, http.StatusBadRequest, "invalid day")
		return p, false
	}
	p.Today = pgtype.Date{Time: today, Valid: true}
	if q.Has("offset") {
		num, err := strconv.ParseInt(q.Get("offset"), 10, 32)
		if err != nil || num < 0 {
			writeError(w, http.StatusBadRequest, "invalid offset")
			return p, false
		}
		p.PageOffset = int32(num)
	}
	if q.Has("limit") {
		num, err := strconv.ParseInt(q.Get("limit"), 10, 32)
		if err != nil || num < 1 || num > 100 {
			writeError(w, http.StatusBadRequest, "limit must be between 1 and 100")
			return p, false
		}
		p.PageSize = int32(num)
	}
	projectID, ok := parseProjectIDParam(w, r)
	p.ProjectID = projectID
	return p, ok
}

// ListWorkbench reads the viewer's open issues, including manually created
// work with no project or run. It never returns inbox bodies or run payloads.
func (h *Handler) ListWorkbench(w http.ResponseWriter, r *http.Request) {
	workspaceID := chi.URLParam(r, "id")
	id, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}
	p, ok := h.parseWorkbenchFilters(w, r)
	if !ok {
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}
	restricted, ok := h.dashboardRestrictedAgents(w, r, workspaceID, member.Role)
	if !ok {
		return
	}
	p.HiddenAgentIds = make([]pgtype.UUID, 0, len(restricted))
	for agentID := range restricted {
		p.HiddenAgentIds = append(p.HiddenAgentIds, parseUUID(agentID))
	}
	p.WorkspaceID = id
	p.ViewerID = member.UserID
	p.HiddenProjectIds = hidden.Param()
	p.Prefix = h.getIssuePrefix(r.Context(), id)
	keys := h.projectStatusKeySets(r.Context(), id)
	p.TerminalKeys, p.StartedKeys = keys.terminal, keys.started
	rows, err := h.Queries.ListWorkbench(r.Context(), p)
	if err != nil || len(rows) == 0 {
		slog.Warn("workbench unavailable", "workspace_id", workspaceID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to load workbench")
		return
	}
	first := rows[0]
	response := workbenchResponse{
		GeneratedAt: timestampToString(first.GeneratedAt), OldestWait: timestampToPtr(first.OldestWait),
		Counts: workbenchCounts{All: first.OpenCount, Mine: first.MineCount, Review: first.ReviewCount,
			Waiting: first.WaitingCount, Stale: first.StaleCount, Unassigned: first.UnassignedCount,
			Risk: first.RiskCount, Overdue: first.OverdueCount, DueSoon: first.DueSoonCount, Trouble: first.TroubleCount},
		Total: first.Total, Items: make([]workbenchIssue, 0, len(rows)),
	}
	for _, row := range rows {
		if !row.ID.Valid {
			continue
		}
		item := workbenchIssue{
			ID: uuidToString(row.ID), Identifier: p.Prefix + "-" + strconv.Itoa(int(row.Number.Int32)), Title: row.Title.String,
			Status: row.Status.String, ProjectID: uuidToPtr(row.ProjectID),
			AssigneeType: textToPtr(row.AssigneeType), AssigneeID: uuidToPtr(row.AssigneeID),
			DueDate: dateToPtr(row.DueDate), Reason: row.Reason, Mentioned: row.Mentioned,
			Review: row.Review, Overdue: row.Overdue, DueSoon: row.DueSoon, Trouble: row.Trouble,
			Stale: row.Stale, WaitingSince: timestampToPtr(row.WaitingSince),
			LastActive: timestampToString(row.LastActive),
		}
		if row.ParentNumber.Valid {
			item.ParentIdentifier = p.Prefix + "-" + strconv.Itoa(int(row.ParentNumber.Int32))
			item.ParentTitle = row.ParentTitle.String
		}
		response.Items = append(response.Items, item)
	}
	writeJSON(w, http.StatusOK, response)
}
