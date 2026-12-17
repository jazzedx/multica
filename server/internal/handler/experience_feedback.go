package handler

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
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
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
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
	ID          string                               `json:"id"`
	DisplayID   string                               `json:"display_id"`
	TypeKey     string                               `json:"type_key"`
	Title       string                               `json:"title"`
	SceneKey    string                               `json:"scene_key"`
	Status      string                               `json:"status"`
	CreatedAt   string                               `json:"created_at"`
	UpdatedAt   string                               `json:"updated_at"`
	Reporter    ExperienceFeedbackHandlerView        `json:"reporter"`
	Handler     *ExperienceFeedbackHandlerView       `json:"handler"`
	LinkedIssue *ExperienceFeedbackLinkedIssueView   `json:"linked_issue"`
	Permissions ExperienceFeedbackPermissions        `json:"permissions"`
	Transitions []ExperienceFeedbackTransitionOption `json:"transitions"`
}

type ExperienceFeedbackSummaryResponse struct {
	All             int64 `json:"all"`
	AcceptedBucket  int64 `json:"accepted_bucket"`
	ClosedBucket    int64 `json:"closed_bucket"`
	PendingForAdmin int64 `json:"pending_for_admin"`
	NeedsVerifyMine int64 `json:"needs_verify_for_reporter"`
}

func experienceFeedbackListFilters(r *http.Request, viewerUserID string, admin bool) (typeKey pgtype.Text, statusIn []string, reporterID pgtype.UUID, handlerID pgtype.UUID) {
	q := r.URL.Query()
	if tk := strings.TrimSpace(q.Get("type_key")); tk != "" {
		typeKey = pgtype.Text{String: tk, Valid: true}
	}
	view := strings.TrimSpace(q.Get("view"))
	switch view {
	case "mine_submitted":
		if viewerUserID != "" {
			reporterID = parseUUID(viewerUserID)
		}
	case "pending":
		// 「待我处理」: admins see pending feedback waiting to be accepted;
		// everyone else sees the feedback currently assigned to them.
		if admin {
			statusIn = []string{"pending"}
		} else if viewerUserID != "" {
			handlerID = parseUUID(viewerUserID)
		}
	case "needs_verify":
		statusIn = []string{"awaiting_verification"}
		if viewerUserID != "" {
			reporterID = parseUUID(viewerUserID)
		}
	case "closed":
		statusIn = []string{"closed"}
	case "open":
		statusIn = []string{"accepted", "in_progress", "awaiting_verification"}
	default:
		bucket := strings.TrimSpace(q.Get("bucket"))
		switch bucket {
		case "accepted":
			statusIn = []string{"accepted", "in_progress", "awaiting_verification"}
		case "closed":
			statusIn = []string{"closed", "declined"}
		}
	}
	return typeKey, statusIn, reporterID, handlerID
}

func experienceFeedbackTitleIlike(r *http.Request) pgtype.Text {
	raw := strings.TrimSpace(r.URL.Query().Get("q"))
	if raw == "" {
		return pgtype.Text{}
	}
	return pgtype.Text{String: "%" + escapeLike(raw) + "%", Valid: true}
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

func (h *Handler) enrichExperienceFeedbackItem(
	r *http.Request,
	member db.Member,
	viewerUserID string,
	row db.ExperienceFeedback,
) ExperienceFeedbackListItem {
	userID := viewerUserID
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
	admin := isExperienceFeedbackAdmin(member.Role)
	reporter := uuidToString(row.ReporterUserID) == userID
	item.Permissions.CanEdit = admin || reporter
	item.Permissions.CanDelete = admin || reporter
	item.Transitions = experienceFeedbackAvailableTransitions(row.Status, admin, reporter)
	if admin && row.Status == "pending" {
		item.Permissions.CanAccept = true
	}
	if admin && row.Status != "closed" && row.Status != "declined" {
		item.Permissions.CanAssign = true
	}
	if admin && !row.LinkedIssueID.Valid && (row.Status == "accepted" || row.Status == "in_progress") {
		item.Permissions.CanHandover = true
	}
	if row.Status == "awaiting_verification" && (reporter || admin) {
		item.Permissions.CanVerify = true
	}
	if row.HandlerType.Valid && row.HandlerID.Valid {
		item.Handler = &ExperienceFeedbackHandlerView{
			Type: row.HandlerType.String,
			ID:   uuidToString(row.HandlerID),
		}
	}
	if row.LinkedIssueID.Valid {
		ident := uuidToString(row.LinkedIssueID)
		if issue, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
			ID:          row.LinkedIssueID,
			WorkspaceID: row.WorkspaceID,
		}); err == nil && issue.ID.Valid {
			if ws, werr := h.Queries.GetWorkspace(r.Context(), row.WorkspaceID); werr == nil {
				ident = ws.IssuePrefix + "-" + strconv.Itoa(int(issue.Number))
			}
		}
		item.LinkedIssue = &ExperienceFeedbackLinkedIssueView{
			ID:         uuidToString(row.LinkedIssueID),
			Identifier: ident,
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
	admin := isExperienceFeedbackAdmin(member.Role)
	typeKey, statusIn, reporterID, handlerID := experienceFeedbackListFilters(r, viewerUserID, admin)
	if statusIn == nil {
		statusIn = []string{}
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
	titleIlike := experienceFeedbackTitleIlike(r)
	sortField, sortDir, workflowSort := experienceFeedbackListSort(r)

	countParams := db.CountExperienceFeedbackParams{
		WorkspaceID:    wsUUID,
		TypeKey:        typeKey,
		ReporterUserID: reporterID,
		HandlerID:      handlerID,
		StatusIn:       statusIn,
		TitleIlike:     titleIlike,
	}
	total, err := h.Queries.CountExperienceFeedback(r.Context(), countParams)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to count feedback")
		return
	}
	var rows []db.ExperienceFeedback
	if workflowSort {
		rows, err = h.Queries.ListExperienceFeedbackWorkflowOrder(r.Context(), db.ListExperienceFeedbackWorkflowOrderParams{
			WorkspaceID:    wsUUID,
			TypeKey:        typeKey,
			ReporterUserID: reporterID,
			HandlerID:      handlerID,
			StatusIn:       statusIn,
			TitleIlike:     titleIlike,
			PageLimit:      int32(pageSize),
			PageOffset:     int32(offset),
		})
	} else {
		rows, err = h.Queries.ListExperienceFeedback(r.Context(), db.ListExperienceFeedbackParams{
			WorkspaceID:    wsUUID,
			TypeKey:        typeKey,
			ReporterUserID: reporterID,
			HandlerID:      handlerID,
			StatusIn:       statusIn,
			TitleIlike:     titleIlike,
			SortField:      sortField,
			SortDir:        sortDir,
			PageLimit:      int32(pageSize),
			PageOffset:     int32(offset),
		})
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list feedback")
		return
	}

	items := make([]ExperienceFeedbackListItem, 0, len(rows))
	for _, row := range rows {
		item := h.enrichExperienceFeedbackItem(r, member, viewerUserID, row)
		h.hydrateExperienceFeedbackNames(r, &item)
		items = append(items, item)
	}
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
		WorkspaceID: wsUUID,
		StatusIn:    []string{},
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}
	accepted, err := h.Queries.CountExperienceFeedback(r.Context(), db.CountExperienceFeedbackParams{
		WorkspaceID: wsUUID,
		StatusIn:    []string{"accepted", "in_progress", "awaiting_verification"},
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}
	closed, err := h.Queries.CountExperienceFeedback(r.Context(), db.CountExperienceFeedbackParams{
		WorkspaceID: wsUUID,
		StatusIn:    []string{"closed", "declined"},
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
	TypeKey  string `json:"type_key"`
	Title    string `json:"title"`
	Body     string `json:"body"`
	SceneKey string `json:"scene_key"`
}

func validExperienceFeedbackTypeKey(key string) bool {
	_, ok := experienceFeedbackTypePrefix[key]
	return ok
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
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}
	userID, ok := requireUserID(w, r)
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

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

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
		WorkspaceID:    wsUUID,
		TypeKey:        req.TypeKey,
		Number:         num,
		Title:          req.Title,
		Body:           req.Body,
		SceneKey:       req.SceneKey,
		ReporterUserID: parseUUID(userID),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	if _, err := qtx.CreateExperienceFeedbackEvent(r.Context(), db.CreateExperienceFeedbackEventParams{
		WorkspaceID: wsUUID,
		FeedbackID:  created.ID,
		Kind:        "system",
		ActorType:   "member",
		ActorID:     parseUUID(userID),
		ToStatus:    pgtype.Text{String: "pending", Valid: true},
		Payload:     []byte(`{"action":"created"}`),
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}

	item := h.enrichExperienceFeedbackItem(r, member, userID, created)
	h.hydrateExperienceFeedbackNames(r, &item)
	writeJSON(w, http.StatusCreated, item)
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
