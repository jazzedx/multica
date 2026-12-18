package handler

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

var experienceFeedbackDisplayIDRe = regexp.MustCompile(`(?i)^(VERT-BUG|VERT-IMPROVE|VERT-FEAT)-(\d+)$`)

var experienceFeedbackTypePrefix = map[string]string{
	"problem":      "VERT-BUG",
	"optimization": "VERT-IMPROVE",
	"requirement":  "VERT-FEAT",
}

var experienceFeedbackPrefixType = map[string]string{
	"VERT-BUG":     "problem",
	"VERT-IMPROVE": "optimization",
	"VERT-FEAT":    "requirement",
}

func (h *Handler) requireExperienceFeedbackV1(w http.ResponseWriter, r *http.Request) bool {
	if !featureflags.ExperienceFeedbackV1Enabled(r.Context(), h.FeatureFlags) {
		writeError(w, http.StatusNotFound, "not found")
		return false
	}
	return true
}

func experienceFeedbackDisplayID(typeKey string, number int32) string {
	prefix := experienceFeedbackTypePrefix[typeKey]
	if prefix == "" {
		prefix = "VERT-FEED"
	}
	return prefix + "-" + strconv.Itoa(int(number))
}

func (h *Handler) loadExperienceFeedbackForMember(
	w http.ResponseWriter,
	r *http.Request,
	wsUUID pgtype.UUID,
	ref string,
) (db.ExperienceFeedback, bool) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		writeError(w, http.StatusBadRequest, "feedback id required")
		return db.ExperienceFeedback{}, false
	}
	if id, err := util.ParseUUID(ref); err == nil {
		row, err := h.Queries.GetExperienceFeedbackByID(r.Context(), db.GetExperienceFeedbackByIDParams{
			WorkspaceID: wsUUID,
			ID:          id,
		})
		if err != nil {
			writeError(w, http.StatusNotFound, "feedback not found")
			return db.ExperienceFeedback{}, false
		}
		return row, true
	}
	m := experienceFeedbackDisplayIDRe.FindStringSubmatch(ref)
	if m == nil {
		writeError(w, http.StatusBadRequest, "invalid feedback id")
		return db.ExperienceFeedback{}, false
	}
	typeKey := experienceFeedbackPrefixType[strings.ToUpper(m[1])]
	if typeKey == "" {
		writeError(w, http.StatusBadRequest, "invalid feedback id")
		return db.ExperienceFeedback{}, false
	}
	num, err := strconv.ParseInt(m[2], 10, 32)
	if err != nil || num < 1 {
		writeError(w, http.StatusBadRequest, "invalid feedback id")
		return db.ExperienceFeedback{}, false
	}
	row, err := h.Queries.GetExperienceFeedbackByTypeNumber(r.Context(), db.GetExperienceFeedbackByTypeNumberParams{
		WorkspaceID: wsUUID,
		TypeKey:     typeKey,
		Number:      int32(num),
	})
	if err != nil {
		writeError(w, http.StatusNotFound, "feedback not found")
		return db.ExperienceFeedback{}, false
	}
	return row, true
}

func isExperienceFeedbackAdmin(role string) bool {
	return role == "owner" || role == "admin"
}

type ExperienceFeedbackHandlerView struct {
	Type string `json:"type"`
	ID   string `json:"id"`
	Name string `json:"name"`
}

type ExperienceFeedbackLinkedIssueView struct {
	Status         string `json:"status"`
	StatusCategory string `json:"status_category"`
	StatusName     string `json:"status_name,omitempty"`
	ID             string `json:"id"`
	Identifier     string `json:"identifier"`
}

type ExperienceFeedbackPermissions struct {
	CanAccept   bool `json:"can_accept"`
	CanAssign   bool `json:"can_assign"`
	CanHandover bool `json:"can_handover"`
	CanVerify   bool `json:"can_verify"`
	CanEdit     bool `json:"can_edit"`
	CanDelete   bool `json:"can_delete"`
}

// ExperienceFeedbackTransitionOption is one status the list's workflow column
// can move this feedback to for the current viewer.
type ExperienceFeedbackTransitionOption struct {
	ToStatus string `json:"to_status"`
	Action   string `json:"action"`
}

type ExperienceFeedbackListItem struct {
	LinkedIssues []ExperienceFeedbackLinkedIssueView  `json:"linked_issues,omitempty"`
	ID           string                               `json:"id"`
	DisplayID    string                               `json:"display_id"`
	TypeKey      string                               `json:"type_key"`
	Title        string                               `json:"title"`
	SceneKey     string                               `json:"scene_key"`
	Status       string                               `json:"status"`
	CreatedAt    string                               `json:"created_at"`
	UpdatedAt    string                               `json:"updated_at"`
	Reporter     ExperienceFeedbackHandlerView        `json:"reporter"`
	Handler      *ExperienceFeedbackHandlerView       `json:"handler"`
	LinkedIssue  *ExperienceFeedbackLinkedIssueView   `json:"linked_issue"`
	URL          string                               `json:"url"`
	Permissions  ExperienceFeedbackPermissions        `json:"permissions"`
	Transitions  []ExperienceFeedbackTransitionOption `json:"transitions"`
}

type ExperienceFeedbackSummaryResponse struct {
	All             int64 `json:"all"`
	AcceptedBucket  int64 `json:"accepted_bucket"`
	ClosedBucket    int64 `json:"closed_bucket"`
	PendingForAdmin int64 `json:"pending_for_admin"`
	NeedsVerifyMine int64 `json:"needs_verify_for_reporter"`
}

// experienceFeedbackListFilters resolves the list query into column filters.
// ok is false when the caller asked for a view their role may not use, so the
// handler can answer 403 instead of silently falling back to the whole list.
type experienceFeedbackFilter struct {
	TypeKey           pgtype.Text
	SceneKey          pgtype.Text
	TypeKeys          []string
	SubmitterIDs      []pgtype.UUID
	AssigneeIDs       []pgtype.UUID
	IncludeUnassigned bool
	StatusIn          []string
	CreatedFrom       pgtype.Timestamptz
	CreatedTo         pgtype.Timestamptz
}

func splitCSV(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if v := strings.TrimSpace(part); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func parseFeedbackTime(raw string, endOfDay bool) pgtype.Timestamptz {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return pgtype.Timestamptz{}
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return pgtype.Timestamptz{Time: t, Valid: true}
		}
	}
	if t, err := time.Parse("2006-01-02", raw); err == nil {
		if endOfDay {
			t = t.AddDate(0, 0, 1)
		}
		return pgtype.Timestamptz{Time: t, Valid: true}
	}
	return pgtype.Timestamptz{}
}

func experienceFeedbackListFilters(r *http.Request, viewerUserID string, admin bool) (experienceFeedbackFilter, bool) {
	q := r.URL.Query()
	f := experienceFeedbackFilter{}
	if tk := strings.TrimSpace(q.Get("type_key")); tk != "" {
		f.TypeKey = pgtype.Text{String: tk, Valid: true}
	}
	if sk := strings.TrimSpace(q.Get("scene_key")); sk != "" {
		f.SceneKey = pgtype.Text{String: sk, Valid: true}
	}
	f.TypeKeys = splitCSV(q.Get("type_keys"))
	f.CreatedFrom = parseFeedbackTime(q.Get("created_from"), false)
	f.CreatedTo = parseFeedbackTime(q.Get("created_to"), true)

	appendUUID := func(list []pgtype.UUID, raw string) []pgtype.UUID {
		if id, err := util.ParseUUID(raw); err == nil {
			list = append(list, id)
		}
		return list
	}
	for _, raw := range splitCSV(q.Get("submitter_ids")) {
		if strings.EqualFold(raw, "me") {
			if viewerUserID != "" {
				f.SubmitterIDs = appendUUID(f.SubmitterIDs, viewerUserID)
			}
			continue
		}
		f.SubmitterIDs = appendUUID(f.SubmitterIDs, raw)
	}
	if rid := strings.TrimSpace(q.Get("reporter_user_id")); rid != "" {
		f.SubmitterIDs = appendUUID(f.SubmitterIDs, rid)
	}
	for _, raw := range splitCSV(q.Get("assignee_ids")) {
		switch {
		case strings.EqualFold(raw, "me"):
			if viewerUserID != "" {
				f.AssigneeIDs = appendUUID(f.AssigneeIDs, viewerUserID)
			}
		case strings.EqualFold(raw, "unassigned"), strings.EqualFold(raw, "none"):
			f.IncludeUnassigned = true
		default:
			f.AssigneeIDs = appendUUID(f.AssigneeIDs, raw)
		}
	}
	if hid := strings.TrimSpace(q.Get("handler_id")); hid != "" {
		f.AssigneeIDs = appendUUID(f.AssigneeIDs, hid)
	}
	f.StatusIn = splitCSV(q.Get("statuses"))

	view := strings.TrimSpace(q.Get("view"))
	switch view {
	case "mine_submitted":
		if viewerUserID != "" {
			f.SubmitterIDs = appendUUID(f.SubmitterIDs, viewerUserID)
		}
	case "pending_admin":
		// 「待受理」: every feedback still awaiting acceptance, whoever handles
		// it. Admins only — the summary only counts it for them, and the web
		// hides the option for everyone else.
		if !admin {
			return f, false
		}
		f.StatusIn = append(f.StatusIn, "pending")
	case "pending":
		// 「待我处理」: feedback whose current handler (当前处理人) is the
		// viewer — the same rule for admins and ordinary members alike.
		if viewerUserID != "" {
			f.AssigneeIDs = appendUUID(f.AssigneeIDs, viewerUserID)
		}
	case "needs_verify":
		f.StatusIn = append(f.StatusIn, "awaiting_verification")
		if viewerUserID != "" {
			f.SubmitterIDs = appendUUID(f.SubmitterIDs, viewerUserID)
		}
	case "closed":
		f.StatusIn = append(f.StatusIn, "closed")
	case "open":
		f.StatusIn = append(f.StatusIn, "accepted", "in_progress", "awaiting_verification")
	default:
		bucket := strings.TrimSpace(q.Get("bucket"))
		switch bucket {
		case "accepted":
			f.StatusIn = append(f.StatusIn, "accepted", "in_progress", "awaiting_verification")
		case "closed":
			f.StatusIn = append(f.StatusIn, "closed", "declined")
		}
	}
	if f.TypeKeys == nil {
		f.TypeKeys = []string{}
	}
	if f.SubmitterIDs == nil {
		f.SubmitterIDs = []pgtype.UUID{}
	}
	if f.AssigneeIDs == nil {
		f.AssigneeIDs = []pgtype.UUID{}
	}
	if f.StatusIn == nil {
		f.StatusIn = []string{}
	}
	return f, true
}

// experienceFeedbackSearchDirs reads the keyword search. `search_in` selects
// the columns the keyword matches: title (default, the web behaviour), body, or
// all. The web app never sends it; the CLI defaults to all when deduplicating.
func experienceFeedbackSearch(r *http.Request) (pgtype.Text, string) {
	raw := strings.TrimSpace(r.URL.Query().Get("q"))
	searchIn := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("search_in")))
	switch searchIn {
	case "title", "body", "all":
	default:
		searchIn = "title"
	}
	if raw == "" {
		return pgtype.Text{}, searchIn
	}
	// A query written as several words matches items that contain every word
	// in order, with anything (or nothing) between them. "共享智能体 运行时"
	// therefore finds "共享智能体运行时" instead of missing it, which matters
	// most for the CLI dedupe search before creating a new item.
	terms := splitSearchTerms(raw)
	if len(terms) == 0 {
		return pgtype.Text{}, searchIn
	}
	for i, term := range terms {
		terms[i] = escapeLike(term)
	}
	return pgtype.Text{String: "%" + strings.Join(terms, "%") + "%", Valid: true}, searchIn
}

// experienceFeedbackWebURL points at the feedback page, opening the item when
// the display id is known. It is relative when the deployment has no
// configured web origin so callers still get a usable path.
func experienceFeedbackWebURL(appURL, workspaceSlug, displayID string) string {
	if workspaceSlug == "" || displayID == "" {
		return ""
	}
	path := "/" + workspaceSlug + "/feedback?ref=" + url.QueryEscape(displayID)
	if appURL == "" {
		return path
	}
	return strings.TrimRight(appURL, "/") + path
}

// experienceFeedbackListSort reads the header-sort request. `sort` names the
// column (created_at by default) and `order` is asc/desc (desc by default);
// the legacy `sort=workflow` still maps to the workflow-status order.
func experienceFeedbackListSort(r *http.Request) (field string, dir string, workflow bool) {
	q := r.URL.Query()
	rawField := strings.ToLower(strings.TrimSpace(q.Get("sort")))
	rawDir := strings.ToLower(strings.TrimSpace(q.Get("order")))
	if rawDir != "asc" && rawDir != "desc" {
		rawDir = "desc"
	}
	switch rawField {
	case "", "workflow":
		if rawField == "workflow" {
			return "status", "asc", true
		}
		return "created_at", rawDir, false
	case "created_at", "updated_at", "title", "display_id", "type_key", "status":
		return rawField, rawDir, false
	default:
		return "created_at", rawDir, false
	}
}

// Resolve the workspace, links and actors once per page. A quiet open
// board should not need a database round trip per row on every refresh.
func (h *Handler) experienceFeedbackItems(r *http.Request, rows []db.ExperienceFeedback) []ExperienceFeedbackListItem {
	items := make([]ExperienceFeedbackListItem, 0, len(rows))
	if len(rows) == 0 {
		return items
	}
	wsID := rows[0].WorkspaceID
	ws, err := h.Queries.GetWorkspace(r.Context(), wsID)
	var prefix, slug string
	if err == nil {
		prefix = issuePrefixForWorkspace(ws)
		slug = ws.Slug
	}
	links := h.feedbackLinks(r, rows, prefix)
	ids := db.ListFeedbackActorNamesParams{WorkspaceID: wsID}
	for _, row := range rows {
		ids.UserIds = append(ids.UserIds, row.ReporterUserID)
		if row.HandlerID.Valid {
			switch row.HandlerType.String {
			case "member":
				ids.UserIds = append(ids.UserIds, row.HandlerID)
			case "agent":
				ids.AgentIds = append(ids.AgentIds, row.HandlerID)
			}
		}
	}
	type actorKey struct {
		kind string
		id   pgtype.UUID
	}
	names := map[actorKey]string{}
	actors, err := h.Queries.ListFeedbackActorNames(r.Context(), ids)
	if err == nil {
		for _, actor := range actors {
			names[actorKey{actor.ActorType, actor.ID}] = actor.Name
		}
	}
	for _, row := range rows {
		item := experienceFeedbackItem(row, links)
		if slug != "" {
			item.URL = experienceFeedbackWebURL(h.cfg.AppURL, slug, item.DisplayID)
		}
		item.Reporter.Name = names[actorKey{"member", row.ReporterUserID}]
		if item.Handler != nil {
			item.Handler.Name = names[actorKey{row.HandlerType.String, row.HandlerID}]
		}
		items = append(items, item)
	}
	return items
}

func experienceFeedbackItem(
	row db.ExperienceFeedback,
	links map[pgtype.UUID]ExperienceFeedbackLinkedIssueView,
) ExperienceFeedbackListItem {
	item := ExperienceFeedbackListItem{
		ID:        uuidToString(row.ID),
		DisplayID: experienceFeedbackDisplayID(row.TypeKey, row.Number),
		TypeKey:   row.TypeKey,
		Title:     row.Title,
		SceneKey:  row.SceneKey,
		Status:    row.Status,
		CreatedAt: timestampToString(row.CreatedAt),
		UpdatedAt: timestampToString(row.UpdatedAt),
		Reporter: ExperienceFeedbackHandlerView{
			Type: "member",
			ID:   uuidToString(row.ReporterUserID),
		},
		Permissions: ExperienceFeedbackPermissions{},
		Transitions: []ExperienceFeedbackTransitionOption{},
	}
	// Collaboration is open to every workspace member: anyone may edit,
	// delete, assign, hand over and move a feedback through its workflow.
	item.Permissions.CanEdit = true
	item.Permissions.CanDelete = true
	item.Transitions = experienceFeedbackAvailableTransitions(row.Status)
	if row.Status == "pending" {
		item.Permissions.CanAccept = true
	}
	item.Permissions.CanAssign = !row.LinkedIssueID.Valid
	if !row.LinkedIssueID.Valid && (row.Status == "accepted" || row.Status == "in_progress") {
		item.Permissions.CanHandover = true
	}
	if row.Status == "awaiting_verification" {
		item.Permissions.CanVerify = true
	}
	_, primaryVisible := links[row.LinkedIssueID]
	if row.HandlerType.Valid && row.HandlerID.Valid && (!row.LinkedIssueID.Valid || primaryVisible) {
		item.Handler = &ExperienceFeedbackHandlerView{
			Type: row.HandlerType.String,
			ID:   uuidToString(row.HandlerID),
		}
	}
	for _, id := range feedbackLinkIDs(row) {
		if view, ok := links[id]; ok {
			item.LinkedIssues = append(item.LinkedIssues, view)
			if id == row.LinkedIssueID {
				item.LinkedIssue = &view
			}
		}
	}
	return item
}

func (h *Handler) ListExperienceFeedback(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}

	viewerUserID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	if title := strings.TrimSpace(r.URL.Query().Get("similar_title")); title != "" {
		h.similarFeedback(w, r, wsUUID, title, r.URL.Query().Get("similar_scene"))
		return
	}
	admin := isExperienceFeedbackAdmin(member.Role)
	filters, ok := experienceFeedbackListFilters(r, viewerUserID, admin)
	if !ok {
		writeError(w, http.StatusForbidden, "admin role required")
		return
	}
	page := queryIntDefault(r, "page", 1)
	pageSize := queryIntDefault(r, "page_size", 20)
	if page < 1 {
		page = 1
	}
	if pageSize < 1 || pageSize > 50 {
		pageSize = 20
	}
	offset := (page - 1) * pageSize
	searchQuery, searchIn := experienceFeedbackSearch(r)
	sortField, sortDir, workflowSort := experienceFeedbackListSort(r)

	countParams := db.CountExperienceFeedbackParams{
		WorkspaceID:       wsUUID,
		TypeKey:           filters.TypeKey,
		SceneKey:          filters.SceneKey,
		TypeKeys:          filters.TypeKeys,
		SubmitterIds:      filters.SubmitterIDs,
		AssigneeIds:       filters.AssigneeIDs,
		IncludeUnassigned: filters.IncludeUnassigned,
		StatusIn:          filters.StatusIn,
		CreatedFrom:       filters.CreatedFrom,
		CreatedTo:         filters.CreatedTo,
		SearchQuery:       searchQuery,
		SearchIn:          searchIn,
	}
	total, err := h.Queries.CountExperienceFeedback(r.Context(), countParams)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to count feedback")
		return
	}
	var rows []db.ExperienceFeedback
	if workflowSort {
		rows, err = h.Queries.ListExperienceFeedbackWorkflowOrder(r.Context(), db.ListExperienceFeedbackWorkflowOrderParams{
			WorkspaceID:       wsUUID,
			TypeKey:           filters.TypeKey,
			SceneKey:          filters.SceneKey,
			TypeKeys:          filters.TypeKeys,
			SubmitterIds:      filters.SubmitterIDs,
			AssigneeIds:       filters.AssigneeIDs,
			IncludeUnassigned: filters.IncludeUnassigned,
			StatusIn:          filters.StatusIn,
			CreatedFrom:       filters.CreatedFrom,
			CreatedTo:         filters.CreatedTo,
			SearchQuery:       searchQuery,
			SearchIn:          searchIn,
			PageLimit:         int32(pageSize),
			PageOffset:        int32(offset),
		})
	} else {
		rows, err = h.Queries.ListExperienceFeedback(r.Context(), db.ListExperienceFeedbackParams{
			WorkspaceID:       wsUUID,
			TypeKey:           filters.TypeKey,
			SceneKey:          filters.SceneKey,
			TypeKeys:          filters.TypeKeys,
			SubmitterIds:      filters.SubmitterIDs,
			AssigneeIds:       filters.AssigneeIDs,
			IncludeUnassigned: filters.IncludeUnassigned,
			StatusIn:          filters.StatusIn,
			CreatedFrom:       filters.CreatedFrom,
			CreatedTo:         filters.CreatedTo,
			SearchQuery:       searchQuery,
			SearchIn:          searchIn,
			SortField:         sortField,
			SortDir:           sortDir,
			PageLimit:         int32(pageSize),
			PageOffset:        int32(offset),
		})
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list feedback")
		return
	}

	items := h.experienceFeedbackItems(r, rows)
	writeJSON(w, http.StatusOK, map[string]any{
		"items":     items,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
	})
}

func (h *Handler) GetExperienceFeedbackSummary(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}
	userID := parseUUID(uuidToString(member.UserID))

	all, err := h.Queries.CountExperienceFeedback(r.Context(), db.CountExperienceFeedbackParams{
		WorkspaceID:  wsUUID,
		TypeKeys:     []string{},
		SubmitterIds: []pgtype.UUID{},
		AssigneeIds:  []pgtype.UUID{},
		StatusIn:     []string{},
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}
	accepted, err := h.Queries.CountExperienceFeedback(r.Context(), db.CountExperienceFeedbackParams{
		WorkspaceID:  wsUUID,
		TypeKeys:     []string{},
		SubmitterIds: []pgtype.UUID{},
		AssigneeIds:  []pgtype.UUID{},
		StatusIn:     []string{"accepted", "in_progress", "awaiting_verification"},
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}
	closed, err := h.Queries.CountExperienceFeedback(r.Context(), db.CountExperienceFeedbackParams{
		WorkspaceID:  wsUUID,
		TypeKeys:     []string{},
		SubmitterIds: []pgtype.UUID{},
		AssigneeIds:  []pgtype.UUID{},
		StatusIn:     []string{"closed", "declined"},
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}
	var pendingAdmin int64
	if isExperienceFeedbackAdmin(member.Role) {
		pendingAdmin, err = h.Queries.CountExperienceFeedbackByStatus(r.Context(), db.CountExperienceFeedbackByStatusParams{
			WorkspaceID: wsUUID,
			Status:      "pending",
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
			return
		}
	}
	needsVerify, err := h.Queries.CountExperienceFeedbackNeedsVerifyForReporter(r.Context(), db.CountExperienceFeedbackNeedsVerifyForReporterParams{
		WorkspaceID:    wsUUID,
		ReporterUserID: userID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}

	writeJSON(w, http.StatusOK, ExperienceFeedbackSummaryResponse{
		All:             all,
		AcceptedBucket:  accepted,
		ClosedBucket:    closed,
		PendingForAdmin: pendingAdmin,
		NeedsVerifyMine: needsVerify,
	})
}

type CreateExperienceFeedbackRequest struct {
	TypeKey       string   `json:"type_key"`
	Title         string   `json:"title"`
	Body          string   `json:"body"`
	SceneKey      string   `json:"scene_key"`
	AttachmentIDs []string `json:"attachment_ids"`
}

func validExperienceFeedbackTypeKey(key string) bool {
	_, ok := experienceFeedbackTypePrefix[key]
	return ok
}

// ExperienceFeedbackCreateResponse returns the feedback in the same shape as
// the detail endpoint, plus whether this response replayed an earlier create
// (same Idempotency-Key) and the key it was attributed to.
type ExperienceFeedbackCreateResponse struct {
	ExperienceFeedbackDetailResponse
	Replayed       bool   `json:"replayed"`
	IdempotencyKey string `json:"idempotency_key,omitempty"`
}

func (h *Handler) CreateExperienceFeedbackItem(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	_, ok = h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}
	_, ok = requireUserID(w, r)
	if !ok {
		return
	}
	actor, ok := h.resolveFeedbackActor(w, r, workspaceID)
	if !ok {
		return
	}

	var req CreateExperienceFeedbackRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	req.Body = strings.TrimSpace(req.Body)
	req.SceneKey = strings.TrimSpace(req.SceneKey)
	if req.Title == "" || !validExperienceFeedbackTypeKey(req.TypeKey) || req.SceneKey == "" {
		writeError(w, http.StatusBadRequest, "invalid feedback fields")
		return
	}
	attachmentIDs := make([]pgtype.UUID, 0, len(req.AttachmentIDs))
	for _, raw := range req.AttachmentIDs {
		id, ok := parseAttachmentID(raw)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid attachment_ids")
			return
		}
		attachmentIDs = append(attachmentIDs, id)
	}

	idempotencyKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	requestHash := experienceFeedbackRequestHash(req)

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

	if idempotencyKey != "" {
		if len(idempotencyKey) > 200 {
			writeError(w, http.StatusBadRequest, "invalid Idempotency-Key")
			return
		}
		if _, err := qtx.CreateExperienceFeedbackIdempotency(r.Context(), db.CreateExperienceFeedbackIdempotencyParams{
			WorkspaceID:    wsUUID,
			IdempotencyKey: idempotencyKey,
			RequestHash:    requestHash,
		}); err != nil {
			if !errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return
			}
			// The key was already used: replay the original feedback for the
			// same request, refuse a different one.
			existing, err := qtx.GetExperienceFeedbackIdempotency(r.Context(), db.GetExperienceFeedbackIdempotencyParams{
				WorkspaceID:    wsUUID,
				IdempotencyKey: idempotencyKey,
			})
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return
			}
			if existing.RequestHash != requestHash {
				writeError(w, http.StatusConflict, "idempotency key already used with a different request")
				return
			}
			if !existing.FeedbackID.Valid {
				writeError(w, http.StatusConflict, "request with this idempotency key is still in progress")
				return
			}
			row, err := qtx.GetExperienceFeedbackByID(r.Context(), db.GetExperienceFeedbackByIDParams{
				WorkspaceID: wsUUID,
				ID:          existing.FeedbackID,
			})
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return
			}
			duplicateURLs, ok := h.reconcileReplayAttachments(w, r, qtx, wsUUID, row.ID, attachmentIDs, actor)
			if !ok {
				return
			}
			if err := tx.Commit(r.Context()); err != nil {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return
			}
			// Only drop the stored objects once the rows are really gone.
			h.deleteS3Objects(r.Context(), duplicateURLs)
			detail, ok := h.experienceFeedbackDetailResponse(w, r, row)
			if !ok {
				return
			}
			writeJSON(w, http.StatusOK, ExperienceFeedbackCreateResponse{
				ExperienceFeedbackDetailResponse: detail,
				Replayed:                         true,
				IdempotencyKey:                   idempotencyKey,
			})
			return
		}
	}

	num, err := qtx.IncrementExperienceFeedbackCounter(r.Context(), db.IncrementExperienceFeedbackCounterParams{
		WorkspaceID: wsUUID,
		TypeKey:     req.TypeKey,
	})
	if err != nil {
		slog.Warn("increment experience feedback counter failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	created, err := qtx.CreateExperienceFeedback(r.Context(), db.CreateExperienceFeedbackParams{
		WorkspaceID:     wsUUID,
		TypeKey:         req.TypeKey,
		Number:          num,
		Title:           req.Title,
		Body:            req.Body,
		SceneKey:        req.SceneKey,
		ReporterUserID:  parseUUID(actor.ReporterID),
		SubmittedByType: pgtype.Text{String: actor.Type, Valid: true},
		SubmittedByID:   parseUUID(actor.ID),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	for _, attachmentID := range attachmentIDs {
		if _, err := qtx.BindAttachmentToFeedback(r.Context(), db.BindAttachmentToFeedbackParams{
			UploaderType: actor.Type, UploaderID: parseUUID(actor.ID),
			ID:          attachmentID,
			WorkspaceID: wsUUID,
			FeedbackID:  created.ID,
		}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusBadRequest, "attachment not found")
				return
			}
			writeError(w, http.StatusInternalServerError, "failed to create feedback")
			return
		}
	}
	if _, err := qtx.CreateExperienceFeedbackEvent(r.Context(), db.CreateExperienceFeedbackEventParams{
		WorkspaceID: wsUUID,
		FeedbackID:  created.ID,
		Kind:        "system",
		ActorType:   actor.Type,
		ActorID:     parseUUID(actor.ID),
		ToStatus:    pgtype.Text{String: "pending", Valid: true},
		Payload:     []byte(`{"action":"created"}`),
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	if idempotencyKey != "" {
		if err := qtx.SetExperienceFeedbackIdempotencyFeedback(r.Context(), db.SetExperienceFeedbackIdempotencyFeedbackParams{
			WorkspaceID:    wsUUID,
			IdempotencyKey: idempotencyKey,
			FeedbackID:     created.ID,
		}); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create feedback")
			return
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}

	h.publishFeedbackChange(workspaceID)
	detail, ok := h.experienceFeedbackDetailResponse(w, r, created)
	if !ok {
		return
	}
	writeJSON(w, http.StatusCreated, ExperienceFeedbackCreateResponse{
		ExperienceFeedbackDetailResponse: detail,
		IdempotencyKey:                   idempotencyKey,
	})
}

func queryIntDefault(r *http.Request, key string, def int) int {
	v := strings.TrimSpace(r.URL.Query().Get(key))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return def
	}
	return n
}

// feedbackAttachmentHasOtherBinding reports whether an attachment already
// belongs to another record (issue, comment, chat, task or captured source
// context). Such a row must never be treated as a retry duplicate.
func feedbackAttachmentHasOtherBinding(a db.Attachment) bool {
	return a.IssueID.Valid || a.CommentID.Valid || a.ChatSessionID.Valid ||
		a.ChatMessageID.Valid || a.TaskID.Valid || a.SourceContextID.Valid
}

// feedbackActorOwnsAttachment reports whether the acting member or agent
// uploaded this attachment. Cleanup only ever removes the retry's own upload.
func feedbackActorOwnsAttachment(a db.Attachment, actor feedbackActor) bool {
	return a.UploaderType == actor.Type && uuidToString(a.UploaderID) == actor.ID
}

// reconcileReplayAttachments handles attachment_ids sent with an idempotent
// replay. The original create already committed its attachments, so files the
// retry uploaded again are duplicates: delete the unbound copy instead of
// leaving it behind. A file the feedback is still missing (the first attempt
// failed before binding it) is bound now so the retry converges.
//
// It returns the storage URLs of rows deleted as duplicates so the caller can
// remove their objects after the transaction commits, and whether the replay
// may proceed. Deletion is limited to uploads by this same actor that carry no
// other business binding.
func (h *Handler) reconcileReplayAttachments(
	w http.ResponseWriter,
	r *http.Request,
	qtx *db.Queries,
	wsUUID pgtype.UUID,
	feedbackID pgtype.UUID,
	attachmentIDs []pgtype.UUID,
	actor feedbackActor,
) ([]string, bool) {
	if len(attachmentIDs) == 0 {
		return nil, true
	}
	existing, err := qtx.ListFeedbackAttachments(r.Context(), db.ListFeedbackAttachmentsParams{
		WorkspaceID: wsUUID,
		FeedbackID:  feedbackID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return nil, false
	}
	attachedNames := make(map[string]int, len(existing))
	for _, a := range existing {
		attachedNames[a.Filename]++
	}
	deletedURLs := make([]string, 0)
	for _, attachmentID := range attachmentIDs {
		att, err := qtx.LockAttachmentRow(r.Context(), db.LockAttachmentRowParams{
			ID:          attachmentID,
			WorkspaceID: wsUUID,
		})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusBadRequest, "attachment not found")
				return nil, false
			}
			writeError(w, http.StatusInternalServerError, "failed to create feedback")
			return nil, false
		}
		if att.FeedbackID == feedbackID {
			if attachedNames[att.Filename] > 0 {
				attachedNames[att.Filename]--
			}
			continue
		}
		if att.FeedbackID.Valid {
			writeError(w, http.StatusBadRequest, "attachment not found")
			return nil, false
		}
		if feedbackAttachmentHasOtherBinding(att) {
			writeError(w, http.StatusBadRequest, "attachment not found")
			return nil, false
		}
		if attachedNames[att.Filename] > 0 {
			attachedNames[att.Filename]--
			if !feedbackActorOwnsAttachment(att, actor) {
				writeError(w, http.StatusBadRequest, "attachment not found")
				return nil, false
			}
			deleted, err := qtx.DeleteAttachment(r.Context(), db.DeleteAttachmentParams{
				ID:          att.ID,
				WorkspaceID: wsUUID,
			})
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return nil, false
			}
			if err == nil && deleted.Changed {
				deletedURLs = append(deletedURLs, att.Url)
			}
			continue
		}
		if _, err := qtx.BindAttachmentToFeedback(r.Context(), db.BindAttachmentToFeedbackParams{
			UploaderType: actor.Type, UploaderID: parseUUID(actor.ID),
			ID:          att.ID,
			WorkspaceID: wsUUID,
			FeedbackID:  feedbackID,
		}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusBadRequest, "attachment not found")
				return nil, false
			}
			writeError(w, http.StatusInternalServerError, "failed to create feedback")
			return nil, false
		}
	}
	return deletedURLs, true
}

// Send an invalidation only. Each viewer reloads the links they may access.
func (h *Handler) publishFeedbackChange(workspaceID string) {
	h.publish(protocol.EventFeedbackChanged, workspaceID, "system", "", map[string]any{})
}
