package handler

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type ExperienceFeedbackDetailResponse struct {
	ExperienceFeedbackListItem
	Body   string                        `json:"body"`
	Events []ExperienceFeedbackEventView `json:"events"`
}

type ExperienceFeedbackEventView struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	ActorType  string `json:"actor_type"`
	ActorID    string `json:"actor_id"`
	ActorName  string `json:"actor_name,omitempty"`
	FromStatus string `json:"from_status,omitempty"`
	ToStatus   string `json:"to_status,omitempty"`
	CreatedAt  string `json:"created_at"`
}

type ExperienceFeedbackCommentView struct {
	ID         string `json:"id"`
	AuthorType string `json:"author_type"`
	AuthorID   string `json:"author_id"`
	AuthorName string `json:"author_name,omitempty"`
	Content    string `json:"content"`
	CreatedAt  string `json:"created_at"`
}

type ExperienceFeedbackTypeView struct {
	TypeKey  string `json:"type_key"`
	Label    string `json:"label"`
	IDPrefix string `json:"id_prefix"`
}

type ExperienceFeedbackTransitionRequest struct {
	Action      string `json:"action"`
	ToStatus    string `json:"to_status"`
	Note        string `json:"note"`
	HandlerType string `json:"handler_type"`
	HandlerID   string `json:"handler_id"`
	IssueID     string `json:"issue_id"`
}

func (h *Handler) fillExperienceFeedbackActorName(r *http.Request, actorType string, actorID pgtype.UUID) string {
	if !actorID.Valid {
		return ""
	}
	switch actorType {
	case "member":
		if user, err := h.Queries.GetUser(r.Context(), actorID); err == nil {
			return user.Name
		}
	case "agent":
		if agent, err := h.Queries.GetAgent(r.Context(), actorID); err == nil {
			return agent.Name
		}
	}
	return ""
}

func (h *Handler) hydrateExperienceFeedbackNames(r *http.Request, item *ExperienceFeedbackListItem) {
	item.Reporter.Name = h.fillExperienceFeedbackActorName(r, "member", parseUUID(item.Reporter.ID))
	if item.Handler != nil {
		item.Handler.Name = h.fillExperienceFeedbackActorName(r, item.Handler.Type, parseUUID(item.Handler.ID))
	}
}

func (h *Handler) GetExperienceFeedbackDetail(w http.ResponseWriter, r *http.Request) {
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
	ref := chi.URLParam(r, "ref")
	row, ok := h.loadExperienceFeedbackForMember(w, r, wsUUID, ref)
	if !ok {
		return
	}

	item := h.enrichExperienceFeedbackItem(r, member, viewerUserID, row)
	h.hydrateExperienceFeedbackNames(r, &item)

	events, err := h.Queries.ListExperienceFeedbackEvents(r.Context(), db.ListExperienceFeedbackEventsParams{
		WorkspaceID: wsUUID,
		FeedbackID:  row.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load feedback")
		return
	}
	eventViews := make([]ExperienceFeedbackEventView, 0, len(events))
	for _, ev := range events {
		view := ExperienceFeedbackEventView{
			ID:        uuidToString(ev.ID),
			Kind:      ev.Kind,
			ActorType: ev.ActorType,
			ActorID:   uuidToString(ev.ActorID),
			CreatedAt: timestampToString(ev.CreatedAt),
		}
		view.ActorName = h.fillExperienceFeedbackActorName(r, ev.ActorType, ev.ActorID)
		if ev.FromStatus.Valid {
			view.FromStatus = ev.FromStatus.String
		}
		if ev.ToStatus.Valid {
			view.ToStatus = ev.ToStatus.String
		}
		eventViews = append(eventViews, view)
	}

	writeJSON(w, http.StatusOK, ExperienceFeedbackDetailResponse{
		ExperienceFeedbackListItem: item,
		Body:                       row.Body,
		Events:                     eventViews,
	})
}

func (h *Handler) GetExperienceFeedbackTypes(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	if _, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found"); !ok {
		return
	}
	types := []ExperienceFeedbackTypeView{
		{TypeKey: "problem", Label: "问题单", IDPrefix: "VERT-BUG"},
		{TypeKey: "optimization", Label: "优化单", IDPrefix: "VERT-IMPROVE"},
		{TypeKey: "requirement", Label: "需求单", IDPrefix: "VERT-FEAT"},
	}
	writeJSON(w, http.StatusOK, map[string]any{"types": types})
}

func (h *Handler) ListExperienceFeedbackComments(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	if _, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found"); !ok {
		return
	}
	ref := chi.URLParam(r, "ref")
	row, ok := h.loadExperienceFeedbackForMember(w, r, wsUUID, ref)
	if !ok {
		return
	}
	rows, err := h.Queries.ListExperienceFeedbackComments(r.Context(), db.ListExperienceFeedbackCommentsParams{
		WorkspaceID: wsUUID,
		FeedbackID:  row.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list comments")
		return
	}
	out := make([]ExperienceFeedbackCommentView, 0, len(rows))
	for _, c := range rows {
		view := ExperienceFeedbackCommentView{
			ID:         uuidToString(c.ID),
			AuthorType: c.AuthorType,
			AuthorID:   uuidToString(c.AuthorID),
			Content:    c.Content,
			CreatedAt:  timestampToString(c.CreatedAt),
		}
		view.AuthorName = h.fillExperienceFeedbackActorName(r, c.AuthorType, c.AuthorID)
		out = append(out, view)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": out})
}

type createExperienceFeedbackCommentRequest struct {
	Content string `json:"content"`
}

func (h *Handler) CreateExperienceFeedbackComment(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	if _, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found"); !ok {
		return
	}
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ref := chi.URLParam(r, "ref")
	row, ok := h.loadExperienceFeedbackForMember(w, r, wsUUID, ref)
	if !ok {
		return
	}
	var req createExperienceFeedbackCommentRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Content = strings.TrimSpace(req.Content)
	if req.Content == "" {
		writeError(w, http.StatusBadRequest, "content required")
		return
	}
	created, err := h.Queries.CreateExperienceFeedbackComment(r.Context(), db.CreateExperienceFeedbackCommentParams{
		WorkspaceID: wsUUID,
		FeedbackID:  row.ID,
		ParentID:    pgtype.UUID{},
		AuthorID:    parseUUID(userID),
		Content:     req.Content,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create comment")
		return
	}
	view := ExperienceFeedbackCommentView{
		ID:         uuidToString(created.ID),
		AuthorType: "member",
		AuthorID:   userID,
		Content:    created.Content,
		CreatedAt:  timestampToString(created.CreatedAt),
	}
	view.AuthorName = h.fillExperienceFeedbackActorName(r, "member", parseUUID(userID))
	writeJSON(w, http.StatusCreated, view)
}

func (h *Handler) TransitionExperienceFeedback(w http.ResponseWriter, r *http.Request) {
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
	ref := chi.URLParam(r, "ref")
	row, ok := h.loadExperienceFeedbackForMember(w, r, wsUUID, ref)
	if !ok {
		return
	}

	var req ExperienceFeedbackTransitionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Action = strings.TrimSpace(req.Action)
	req.ToStatus = strings.TrimSpace(req.ToStatus)
	req.Note = strings.TrimSpace(req.Note)
	req.HandlerType = strings.TrimSpace(req.HandlerType)
	req.HandlerID = strings.TrimSpace(req.HandlerID)
	req.IssueID = strings.TrimSpace(req.IssueID)

	admin := isExperienceFeedbackAdmin(member.Role)
	reporter := uuidToString(row.ReporterUserID) == viewerUserID
	fromStatus := row.Status
	if req.Action == "set_status" {
		// The list's workflow column sends the status the viewer picked; resolve
		// it to the action the state machine knows, so the two paths share one
		// permission matrix.
		resolved := ""
		for _, tr := range experienceFeedbackAvailableTransitions(row.Status, admin, reporter) {
			if tr.ToStatus == req.ToStatus {
				resolved = tr.Action
				break
			}
		}
		if resolved == "" {
			// A status that exists for SOMEONE at this state but not for this
			// viewer is a permission problem, not a bogus target.
			if experienceFeedbackStatusReachable(row.Status, req.ToStatus) {
				writeError(w, http.StatusForbidden, "not allowed")
			} else {
				writeError(w, http.StatusConflict, "invalid status transition")
			}
			return
		}
		req.Action = resolved
	}
	toStatus, errMsg, ok := experienceFeedbackTransitionTarget(req.Action, req.ToStatus, row.Status, admin, reporter)
	if !ok {
		if errMsg == "forbidden" {
			writeError(w, http.StatusForbidden, "not allowed")
			return
		}
		writeError(w, http.StatusConflict, errMsg)
		return
	}

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

	updated := row
	switch req.Action {
	case "accept":
		if req.HandlerType == "" && req.HandlerID == "" {
			u, err := qtx.UpdateExperienceFeedbackStatus(r.Context(), db.UpdateExperienceFeedbackStatusParams{
				WorkspaceID: wsUUID,
				ID:          row.ID,
				Status:      "accepted",
			})
			if err != nil {
				writeError(w, http.StatusConflict, "cannot accept feedback")
				return
			}
			updated = u
		} else {
			if req.HandlerType == "" || req.HandlerID == "" {
				writeError(w, http.StatusBadRequest, "handler required")
				return
			}
			handlerID, err := util.ParseUUID(req.HandlerID)
			if err != nil {
				writeError(w, http.StatusBadRequest, "invalid handler_id")
				return
			}
			if req.HandlerType != "member" && req.HandlerType != "agent" {
				writeError(w, http.StatusBadRequest, "invalid handler_type")
				return
			}
			u, err := qtx.UpdateExperienceFeedbackAccepted(r.Context(), db.UpdateExperienceFeedbackAcceptedParams{
				WorkspaceID:   wsUUID,
				ID:            row.ID,
				HandlerType:   pgtype.Text{String: req.HandlerType, Valid: true},
				HandlerID:     handlerID,
				LinkedIssueID: pgtype.UUID{},
			})
			if err != nil {
				writeError(w, http.StatusConflict, "cannot accept feedback")
				return
			}
			updated = u
		}
	case "set_handler":
		if req.HandlerType == "" || req.HandlerID == "" {
			writeError(w, http.StatusBadRequest, "handler required")
			return
		}
		handlerID, err := util.ParseUUID(req.HandlerID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid handler_id")
			return
		}
		if req.HandlerType != "member" && req.HandlerType != "agent" {
			writeError(w, http.StatusBadRequest, "invalid handler_type")
			return
		}
		u, err := qtx.UpdateExperienceFeedbackHandler(r.Context(), db.UpdateExperienceFeedbackHandlerParams{
			WorkspaceID: wsUUID,
			ID:          row.ID,
			HandlerType: pgtype.Text{String: req.HandlerType, Valid: true},
			HandlerID:   handlerID,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update handler")
			return
		}
		updated = u
	case "link_issue":
		if row.LinkedIssueID.Valid {
			writeError(w, http.StatusConflict, "already linked")
			return
		}
		if strings.TrimSpace(req.IssueID) == "" {
			writeError(w, http.StatusBadRequest, "issue_id required")
			return
		}
		issueUUID, err := util.ParseUUID(req.IssueID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid issue_id")
			return
		}
		if _, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
			ID:          issueUUID,
			WorkspaceID: wsUUID,
		}); err != nil {
			writeError(w, http.StatusBadRequest, "issue not found")
			return
		}
		u, err := qtx.UpdateExperienceFeedbackLinkedIssue(r.Context(), db.UpdateExperienceFeedbackLinkedIssueParams{
			WorkspaceID:   wsUUID,
			ID:            row.ID,
			LinkedIssueID: issueUUID,
		})
		if err != nil {
			writeError(w, http.StatusConflict, "cannot link issue")
			return
		}
		updated = u
		if updated.Status == "accepted" && updated.TypeKey != "requirement" {
			u2, err := qtx.UpdateExperienceFeedbackStatus(r.Context(), db.UpdateExperienceFeedbackStatusParams{
				WorkspaceID: wsUUID,
				ID:          row.ID,
				Status:      "in_progress",
			})
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to update feedback")
				return
			}
			updated = u2
		}
	case "decline":
		u, err := qtx.UpdateExperienceFeedbackStatus(r.Context(), db.UpdateExperienceFeedbackStatusParams{
			WorkspaceID: wsUUID,
			ID:          row.ID,
			Status:      "declined",
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update feedback")
			return
		}
		updated = u
	default:
		u, err := qtx.UpdateExperienceFeedbackStatus(r.Context(), db.UpdateExperienceFeedbackStatusParams{
			WorkspaceID: wsUUID,
			ID:          row.ID,
			Status:      toStatus,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update feedback")
			return
		}
		updated = u
	}

	payload := map[string]string{"action": req.Action}
	if req.Note != "" {
		payload["note"] = req.Note
	}
	if req.IssueID != "" {
		payload["issue_id"] = req.IssueID
	}
	if req.HandlerType != "" && req.HandlerID != "" {
		payload["handler_type"] = req.HandlerType
		payload["handler_id"] = req.HandlerID
	}
	payloadBytes, _ := json.Marshal(payload)
	eventKind := "status_change"
	if req.Action == "set_handler" {
		eventKind = "assignment"
	}
	statusEvent := eventKind == "status_change" && fromStatus != updated.Status
	if _, err := qtx.CreateExperienceFeedbackEvent(r.Context(), db.CreateExperienceFeedbackEventParams{
		WorkspaceID: wsUUID,
		FeedbackID:  row.ID,
		Kind:        eventKind,
		ActorType:   "member",
		ActorID:     parseUUID(viewerUserID),
		FromStatus:  pgtype.Text{String: fromStatus, Valid: statusEvent},
		ToStatus:    pgtype.Text{String: updated.Status, Valid: statusEvent},
		Payload:     payloadBytes,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}

	item := h.enrichExperienceFeedbackItem(r, member, viewerUserID, updated)
	h.hydrateExperienceFeedbackNames(r, &item)
	writeJSON(w, http.StatusOK, item)
}

// experienceFeedbackStatusReachable reports whether any viewer could move a
// feedback at `status` to `toStatus`.
func experienceFeedbackStatusReachable(status, toStatus string) bool {
	for _, tr := range experienceFeedbackAvailableTransitions(status, true, true) {
		if tr.ToStatus == toStatus {
			return true
		}
	}
	return false
}

// experienceFeedbackAvailableTransitions lists the statuses this viewer may
// move the feedback to, in the order the workflow column should offer them.
// A terminal feedback offers nothing.
func experienceFeedbackAvailableTransitions(status string, admin, reporter bool) []ExperienceFeedbackTransitionOption {
	out := make([]ExperienceFeedbackTransitionOption, 0, 8)
	seen := make(map[string]bool, 8)
	add := func(toStatus, action string) {
		if seen[toStatus] {
			return
		}
		seen[toStatus] = true
		out = append(out, ExperienceFeedbackTransitionOption{ToStatus: toStatus, Action: action})
	}
	if admin {
		switch status {
		case "pending":
			add("accepted", "accept")
			add("declined", "decline")
		case "accepted":
			add("in_progress", "start_progress")
		case "in_progress":
			add("awaiting_verification", "request_verification")
		}
	}
	if admin || reporter {
		switch status {
		case "awaiting_verification":
			add("closed", "verify_pass")
			add("in_progress", "verify_reject")
		}
	}
	// Admins may undo a misclick by rolling a feedback back to any earlier
	// state in the workflow, including reopening a terminal one.
	if admin {
		for _, target := range experienceFeedbackRollbackTargets(status) {
			add(target, "rollback")
		}
	}
	return out
}

// experienceFeedbackRollbackTargets lists the states an admin may roll a
// feedback back to from `status`, nearest first.
func experienceFeedbackRollbackTargets(status string) []string {
	switch status {
	case "accepted":
		return []string{"pending"}
	case "in_progress":
		return []string{"accepted", "pending"}
	case "awaiting_verification":
		return []string{"in_progress", "accepted", "pending"}
	case "closed":
		return []string{"awaiting_verification", "in_progress", "accepted", "pending"}
	case "declined":
		return []string{"pending"}
	default:
		return nil
	}
}

func experienceFeedbackCanRollback(fromStatus, toStatus string) bool {
	for _, target := range experienceFeedbackRollbackTargets(fromStatus) {
		if target == toStatus {
			return true
		}
	}
	return false
}

func experienceFeedbackTransitionTarget(action, requestedToStatus, status string, admin, reporter bool) (toStatus string, errMsg string, ok bool) {
	switch action {
	case "accept":
		if !admin || status != "pending" {
			return "", "forbidden", false
		}
		return "accepted", "", true
	case "decline":
		if !admin || status != "pending" {
			return "", "forbidden", false
		}
		return "declined", "", true
	case "start_progress":
		if !admin || status != "accepted" {
			return "", "forbidden", false
		}
		return "in_progress", "", true
	case "request_verification":
		if !admin || status != "in_progress" {
			return "", "forbidden", false
		}
		return "awaiting_verification", "", true
	case "verify_pass":
		if (!reporter && !admin) || status != "awaiting_verification" {
			return "", "forbidden", false
		}
		return "closed", "", true
	case "verify_reject":
		if (!reporter && !admin) || status != "awaiting_verification" {
			return "", "forbidden", false
		}
		return "in_progress", "", true
	case "rollback":
		if !admin {
			return "", "forbidden", false
		}
		if !experienceFeedbackCanRollback(status, requestedToStatus) {
			return "", "invalid status transition", false
		}
		return requestedToStatus, "", true
	case "set_handler":
		if !admin || status == "closed" || status == "declined" {
			return "", "forbidden", false
		}
		return status, "", true
	case "link_issue":
		if !admin || (status != "accepted" && status != "in_progress") {
			return "", "forbidden", false
		}
		return status, "", true
	default:
		return "", "unknown action", false
	}
}

type updateExperienceFeedbackContentRequest struct {
	Title    string `json:"title"`
	Body     string `json:"body"`
	SceneKey string `json:"scene_key"`
}

// UpdateExperienceFeedbackContent edits the reporter's own words: title, rich
// text body and scene. The reporter may fix their own feedback at any point;
// workspace admins may edit any feedback.
func (h *Handler) UpdateExperienceFeedbackContent(w http.ResponseWriter, r *http.Request) {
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
	ref := chi.URLParam(r, "ref")
	row, ok := h.loadExperienceFeedbackForMember(w, r, wsUUID, ref)
	if !ok {
		return
	}
	if !isExperienceFeedbackAdmin(member.Role) && uuidToString(row.ReporterUserID) != viewerUserID {
		writeError(w, http.StatusForbidden, "not allowed")
		return
	}

	var req updateExperienceFeedbackContentRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	req.Body = strings.TrimSpace(req.Body)
	req.SceneKey = strings.TrimSpace(req.SceneKey)
	if req.Title == "" || len([]rune(req.Title)) > 500 ||
		req.SceneKey == "" || len(req.SceneKey) > 128 || len(req.Body) > 50000 {
		writeError(w, http.StatusBadRequest, "invalid feedback fields")
		return
	}

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

	updated, err := qtx.UpdateExperienceFeedbackContent(r.Context(), db.UpdateExperienceFeedbackContentParams{
		WorkspaceID: wsUUID,
		ID:          row.ID,
		Title:       req.Title,
		Body:        req.Body,
		SceneKey:    req.SceneKey,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	if _, err := qtx.CreateExperienceFeedbackEvent(r.Context(), db.CreateExperienceFeedbackEventParams{
		WorkspaceID: wsUUID,
		FeedbackID:  row.ID,
		Kind:        "system",
		ActorType:   "member",
		ActorID:     parseUUID(viewerUserID),
		Payload:     []byte(`{"action":"updated"}`),
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}

	item := h.enrichExperienceFeedbackItem(r, member, viewerUserID, updated)
	h.hydrateExperienceFeedbackNames(r, &item)
	writeJSON(w, http.StatusOK, item)
}

// DeleteExperienceFeedbackItem removes a feedback and everything hanging off
// it. There are no foreign keys (see migration 878), so the application owns
// the cascade.
func (h *Handler) DeleteExperienceFeedbackItem(w http.ResponseWriter, r *http.Request) {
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
	ref := chi.URLParam(r, "ref")
	row, ok := h.loadExperienceFeedbackForMember(w, r, wsUUID, ref)
	if !ok {
		return
	}
	if !isExperienceFeedbackAdmin(member.Role) && uuidToString(row.ReporterUserID) != viewerUserID {
		writeError(w, http.StatusForbidden, "not allowed")
		return
	}

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

	if err := qtx.DeleteExperienceFeedbackCommentsByFeedback(r.Context(), db.DeleteExperienceFeedbackCommentsByFeedbackParams{
		WorkspaceID: wsUUID,
		FeedbackID:  row.ID,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	if err := qtx.DeleteExperienceFeedbackEventsByFeedback(r.Context(), db.DeleteExperienceFeedbackEventsByFeedbackParams{
		WorkspaceID: wsUUID,
		FeedbackID:  row.ID,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	if err := qtx.DeleteExperienceFeedback(r.Context(), db.DeleteExperienceFeedbackParams{
		WorkspaceID: wsUUID,
		ID:          row.ID,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
