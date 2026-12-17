package handler

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/workbench"
)

// WorkbenchAssistantReply forwards a requirement workbench question to the
// custom assistant endpoint.
//
// This handler only resolves who is asking and which workspace the request
// targets. Membership is checked inside the endpoint, so a caller who is not a
// member of the workspace gets a 403 rather than the workspace middleware's
// 404 — which is why the route is registered outside that middleware.
func (h *Handler) WorkbenchAssistantReply(w http.ResponseWriter, r *http.Request) {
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
	}.Reply(w, r, workbench.Actor{
		UserID:      userUUID,
		WorkspaceID: workspaceUUID,
	})
}
