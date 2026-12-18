package handler

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/workbench"
)

// WorkbenchKnowledgeDrafts forwards a project material extraction request to
// the custom workbench package. Like the assistant endpoint it resolves the
// caller and workspace here; membership and project visibility are checked
// inside the endpoint so a non-member gets a 403 instead of a 404.
func (h *Handler) WorkbenchKnowledgeDrafts(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	workspaceUUID, ok := parseUUIDOrBadRequest(w, h.resolveWorkspaceID(r), "workspace id")
	if !ok {
		return
	}

	workbench.Endpoint{
		Store: h.Queries,
		Model: h.LLM,
		ProjectGuard: func(w http.ResponseWriter, r *http.Request, workspaceID string, projectID pgtype.UUID) bool {
			return h.requireProjectVisible(w, r, workspaceID, projectID, http.StatusNotFound, "project not found")
		},
	}.ExtractDrafts(w, r, workbench.Actor{
		UserID:      userUUID,
		WorkspaceID: workspaceUUID,
	})
}
