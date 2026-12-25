package handler

import (
	"log/slog"
	"net/http"

	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/projectaccess"
)

// What members can see of a colleague's personal copy of a shared agent.
//
// A copy is a private agent, yet it does ordinary team work. So:
//
//   - Identity is for the workspace. Any non-guest member may learn, for every
//     personal copy in the workspace, its id, name, avatar, owner and shared
//     agent. See ListPersonalCopies.
//   - Its work on an issue is for whoever can read that issue. See
//     issueWorkHiddenAgents and colleagueCopySnapshot.
//   - Everything else (instructions, model, environment, skills, runtime
//     settings, chats, runs outside an issue) stays private to its owner and
//     the workspace's owners and admins, like any private agent.
//
// Guests keep the stricter private-agent rules throughout.

// PersonalCopyIdentity is everything a colleague may know about a copy itself.
type PersonalCopyIdentity struct {
	ID                 string  `json:"id"`
	Name               string  `json:"name"`
	AvatarURL          *string `json:"avatar_url"`
	OwnerID            *string `json:"owner_id"`
	DefinitionSourceID string  `json:"definition_source_id"`
}

// ListPersonalCopies (GET /api/agents/personal-copies) names the workspace's
// personal copies for display. It grants nothing: pickers and permission checks
// keep using ListAgents. Guests and machine credentials get an empty list.
func (h *Handler) ListPersonalCopies(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	member, ok := h.workspaceMember(w, r, workspaceID)
	if !ok {
		return
	}
	resp := []PersonalCopyIdentity{}
	if projectaccess.IsGuestRole(member.Role) || isMachineCredentialActor(r) {
		writeJSON(w, http.StatusOK, resp)
		return
	}
	rows, err := h.Queries.ListPersonalCopyIdentities(r.Context(), member.WorkspaceID)
	if err != nil {
		slog.Warn("list personal copies failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to list personal copies")
		return
	}
	for _, row := range rows {
		item := PersonalCopyIdentity{
			ID:                 uuidToString(row.ID),
			Name:               row.Name,
			OwnerID:            uuidToPtr(row.OwnerID),
			DefinitionSourceID: uuidToString(row.DefinitionSourceID),
		}
		if row.AvatarUrl != "" {
			item.AvatarURL = h.resolveAvatarURLPtr(&row.AvatarUrl)
		}
		resp = append(resp, item)
	}
	writeJSON(w, http.StatusOK, resp)
}
