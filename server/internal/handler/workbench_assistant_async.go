package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/custom/workbench"
)

// WorkbenchAssistantPoll returns the current state of one async workbench
// assistant request (agent run).
func (h *Handler) WorkbenchAssistantPoll(w http.ResponseWriter, r *http.Request) {
	actor, ok := h.workbenchRequestActor(w, r)
	if !ok {
		return
	}
	h.workbenchEndpoint().Poll(w, r, actor, chi.URLParam(r, "requestId"))
}

// WorkbenchAssistantCancel cancels one async workbench assistant request.
func (h *Handler) WorkbenchAssistantCancel(w http.ResponseWriter, r *http.Request) {
	actor, ok := h.workbenchRequestActor(w, r)
	if !ok {
		return
	}
	h.workbenchEndpoint().Cancel(w, r, actor, chi.URLParam(r, "requestId"))
}

func (h *Handler) workbenchRequestActor(w http.ResponseWriter, r *http.Request) (workbench.Actor, bool) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return workbench.Actor{}, false
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return workbench.Actor{}, false
	}
	workspaceUUID, ok := parseUUIDOrBadRequest(w, h.resolveWorkspaceID(r), "workspace id")
	if !ok {
		return workbench.Actor{}, false
	}
	return workbench.Actor{UserID: userUUID, WorkspaceID: workspaceUUID}, true
}
