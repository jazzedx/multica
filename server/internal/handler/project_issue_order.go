package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/projectorder"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// loadProjectIssueForOrder resolves the project route param and an issue that
// belongs to it. An issue outside the project answers 404, the same as one
// that does not exist.
func (h *Handler) loadProjectIssueForOrder(w http.ResponseWriter, r *http.Request, issueParam string) (issueID, projectID, workspaceID pgtype.UUID, ok bool) {
	projectID, ok = parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "project id")
	if !ok {
		return
	}
	issue, found := h.loadIssueForUser(w, r, issueParam)
	if !found {
		return
	}
	if !issue.ProjectID.Valid || issue.ProjectID != projectID {
		writeError(w, http.StatusNotFound, "issue not found in project")
		return
	}
	return issue.ID, projectID, issue.WorkspaceID, true
}

func writeProjectOrderError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, projectorder.ErrNotInProject):
		writeError(w, http.StatusNotFound, "issue not found in project")
	case errors.Is(err, projectorder.ErrAnchorConflict):
		writeErrorCode(w, http.StatusConflict, "order_conflict", "the project order changed; refresh and retry")
	case errors.Is(err, projectorder.ErrPinnedIssue):
		writeError(w, http.StatusBadRequest, "a pinned issue cannot be moved")
	default:
		writeError(w, http.StatusInternalServerError, "failed to update project order")
	}
}

// publishProjectIssueOrderChanged tells the project's other viewers, and the
// actor's other tabs, to re-read its task order. Call it after the commit and
// only when the visible order changed.
func (h *Handler) publishProjectIssueOrderChanged(r *http.Request, workspaceID, projectID pgtype.UUID) {
	wsID := uuidToString(workspaceID)
	actorType, actorID := h.resolveActor(r, requestUserID(r), wsID)
	h.publish(protocol.EventProjectIssueOrderChanged, wsID, actorType, actorID, map[string]any{
		"project_id": uuidToString(projectID),
	})
}

// PinProjectIssue pins the issue in its project: on top when it is the first
// pin, otherwise right after the first one.
func (h *Handler) PinProjectIssue(w http.ResponseWriter, r *http.Request) {
	issueID, projectID, workspaceID, ok := h.loadProjectIssueForOrder(w, r, chi.URLParam(r, "issueId"))
	if !ok {
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start transaction")
		return
	}
	defer tx.Rollback(r.Context())
	rank, changed, err := projectorder.Pin(r.Context(), tx, workspaceID, projectID, issueID, time.Now().UTC())
	if err != nil {
		writeProjectOrderError(w, err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to pin issue")
		return
	}
	if changed {
		h.publishProjectIssueOrderChanged(r, workspaceID, projectID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"pinned_rank": rank})
}

// UnpinProjectIssue clears the issue's pinned rank, keeping the manual place it
// had, if any.
func (h *Handler) UnpinProjectIssue(w http.ResponseWriter, r *http.Request) {
	issueID, projectID, workspaceID, ok := h.loadProjectIssueForOrder(w, r, chi.URLParam(r, "issueId"))
	if !ok {
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start transaction")
		return
	}
	defer tx.Rollback(r.Context())
	changed, err := projectorder.Unpin(r.Context(), tx, projectID, issueID)
	if err != nil {
		writeProjectOrderError(w, err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to unpin issue")
		return
	}
	if changed {
		h.publishProjectIssueOrderChanged(r, workspaceID, projectID)
	}
	w.WriteHeader(http.StatusNoContent)
}

type moveProjectIssueRequest struct {
	BeforeIssueID string `json:"before_issue_id"`
	AfterIssueID  string `json:"after_issue_id"`
}

// MoveProjectIssue moves an unpinned issue next to an anchor issue inside the
// same project's unpinned block.
func (h *Handler) MoveProjectIssue(w http.ResponseWriter, r *http.Request) {
	issueID, projectID, workspaceID, ok := h.loadProjectIssueForOrder(w, r, chi.URLParam(r, "issueId"))
	if !ok {
		return
	}
	var req moveProjectIssueRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	var before, after *pgtype.UUID
	if req.BeforeIssueID != "" {
		id, err := util.ParseUUID(req.BeforeIssueID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid before_issue_id")
			return
		}
		before = &id
	}
	if req.AfterIssueID != "" {
		id, err := util.ParseUUID(req.AfterIssueID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid after_issue_id")
			return
		}
		after = &id
	}
	if (before == nil) == (after == nil) {
		writeError(w, http.StatusBadRequest, "exactly one of before_issue_id or after_issue_id is required")
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start transaction")
		return
	}
	defer tx.Rollback(r.Context())
	rank, changed, err := projectorder.Move(r.Context(), tx, workspaceID, projectID, issueID, before, after)
	if err != nil {
		writeProjectOrderError(w, err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to move issue")
		return
	}
	if changed {
		h.publishProjectIssueOrderChanged(r, workspaceID, projectID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"manual_rank": rank})
}
