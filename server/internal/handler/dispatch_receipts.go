package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/runrecovery"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// DispatchReceipts uses exactly the task history's issue visibility check.
// Each linked row must belong to that same issue and workspace.
func (h *Handler) DispatchReceipts(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var run pgtype.UUID
	if raw := chi.URLParam(r, "runId"); raw != "" {
		if run, ok = parseUUIDOrBadRequest(w, raw, "run id"); !ok {
			return
		}
		task, err := h.Queries.GetAgentTaskInWorkspace(r.Context(), db.GetAgentTaskInWorkspaceParams{WorkspaceID: issue.WorkspaceID, ID: run})
		if err != nil || task.IssueID != issue.ID {
			writeError(w, http.StatusNotFound, "task not found")
			return
		}
		if !h.requireTaskVisible(w, r, uuidToString(issue.WorkspaceID), task, http.StatusNotFound, "task not found") {
			return
		}
	}
	actor, viewer := h.resolveActor(r, requestUserID(r), uuidToString(issue.WorkspaceID))
	if actor != "member" {
		viewer = ""
	}
	rows, err := runrecovery.Receipts(r.Context(), h.DB, issue, run, chi.URLParam(r, "requestId"), viewer)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load dispatch receipts")
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	if run.Valid {
		writeJSON(w, http.StatusOK, map[string]any{"receipts": rows})
		return
	}
	if len(rows) == 0 {
		writeError(w, http.StatusNotFound, "receipt not found")
		return
	}
	writeJSON(w, http.StatusOK, rows[0])
}
