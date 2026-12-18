package handler

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// requireIssueDeletion checks the entire selection before cancelling runs or
// deleting any records. Owners and admins may delete any issue; members may
// delete their own issues and those created by agents they currently own
// or that recorded them as the original requester. Agents can delete only
// issues they created and never inherit their token user's rights.
func (h *Handler) requireIssueDeletion(w http.ResponseWriter, r *http.Request, workspaceID pgtype.UUID, issues []db.Issue) bool {
	// Cloud PATs have a user but no bound agent. They cannot claim that user's
	// deletion rights; only task tokens identify a machine creator reliably.
	if isMachineCredentialActor(r) && r.Header.Get("X-Actor-Source") != "task_token" {
		writeError(w, http.StatusForbidden, "issue deletion requires a human or a bound agent identity")
		return false
	}
	wsID := uuidToString(workspaceID)
	actorType, actorID := h.resolveActor(r, requestUserID(r), wsID)
	if actorType == "member" {
		member, ok := h.workspaceMember(w, r, wsID)
		if !ok {
			return false
		}
		if roleAllowed(member.Role, "owner", "admin") {
			return true
		}
		if member.Role != "member" {
			writeError(w, http.StatusForbidden, "only workspace members can delete issues")
			return false
		}
	}
	ownedAgents := make(map[pgtype.UUID]bool)
	for _, issue := range issues {
		if issue.CreatorType == actorType && uuidToString(issue.CreatorID) == actorID {
			continue
		}
		if actorType == "member" && issue.CreatorType == "agent" {
			if issue.RequesterUserID.Valid && uuidToString(issue.RequesterUserID) == actorID {
				continue
			}
			owned, checked := ownedAgents[issue.CreatorID]
			if !checked {
				agent, err := h.Queries.GetAgent(r.Context(), issue.CreatorID)
				owned = err == nil && agent.WorkspaceID == workspaceID && uuidToString(agent.OwnerID) == actorID
				ownedAgents[issue.CreatorID] = owned
			}
			if owned {
				continue
			}
		}
		writeError(w, http.StatusForbidden, "issue deletion is restricted to its creator, the original requester, the creating agent's owner, and workspace owners or admins")
		return false
	}
	return true
}
