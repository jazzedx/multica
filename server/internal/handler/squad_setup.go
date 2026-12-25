package handler

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type squadSetupItem struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	ExistingID string `json:"existing_id,omitempty"`
}

func (h *Handler) canSetUpSquad(ctx context.Context, squad db.Squad, user pgtype.UUID) bool {
	leader, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: squad.WorkspaceID})
	if err != nil || leader.ArchivedAt.Valid || squad.ArchivedAt.Valid {
		return false
	}
	if leader.ShareDefinition {
		return h.canUseSquadDefinition(ctx, leader, user)
	}
	return h.canInvokeAgent(ctx, leader, "member", uuidToString(user), "", uuidToString(squad.WorkspaceID))
}

func (h *Handler) canBindSquadDefinition(ctx context.Context, squadID, ws, source, user pgtype.UUID) bool {
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: squadID, WorkspaceID: ws})
	if err != nil || !h.canSetUpSquad(ctx, squad, user) {
		return false
	}
	// The caller already verified the source grant and runtime ownership.
	if squad.LeaderID == source {
		return true
	}
	shared, err := h.Queries.HasSquadDefinition(ctx, db.HasSquadDefinitionParams{SquadID: squadID, WorkspaceID: ws, MemberID: source})
	return err == nil && shared
}

// SquadPersonalSetup is a read-only preflight. Never return another member's
// personal agents or machines, even to a workspace administrator.
func (h *Handler) SquadPersonalSetup(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	squad, workspaceID, ok := h.loadSquadInWorkspace(w, r)
	if !ok {
		return
	}
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}
	user := member.UserID
	if isMachineCredentialActor(r) || !h.requestIsUser(r, user) || projectaccess.IsGuestRole(member.Role) ||
		!h.canSetUpSquad(ctx, squad, user) {
		writeError(w, http.StatusForbidden, "squad unavailable")
		return
	}
	roster, err := h.Queries.ListSquadMembers(ctx, squad.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check squad members")
		return
	}
	missing := []squadSetupItem{}
	// A role the viewer cannot use (sharing revoked, source archived, or
	// shared with other people only) does not block assigning the squad: the
	// server skips that role for this viewer. Report it without any binding.
	unavailable := []squadSetupItem{}
	for _, slot := range roster {
		if !slot.UsePersonalRuntime || slot.MemberType != "agent" {
			continue
		}
		source, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: slot.MemberID, WorkspaceID: squad.WorkspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			unavailable = append(unavailable, squadSetupItem{ID: uuidToString(slot.MemberID)})
			continue
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to check squad members")
			return
		}
		if !h.canUseSquadDefinition(ctx, source, user) {
			unavailable = append(unavailable, squadSetupItem{ID: uuidToString(source.ID), Name: source.Name})
			continue
		}
		item := squadSetupItem{ID: uuidToString(source.ID), Name: source.Name}
		worker, bound, err := agentinvoke.PersonalSquadAgent(ctx, h.Queries, source, user)
		if errors.Is(err, agentinvoke.ErrSquadBindingConflict) {
			writeError(w, http.StatusConflict, "resolve conflicting personal bindings before assigning")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to check personal bindings")
			return
		}
		if bound {
			continue
		}
		// Restoring an existing binding always requires an explicit choice.
		if worker.ID.Valid {
			item.ExistingID = uuidToString(worker.ID)
		}
		missing = append(missing, item)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"user_id": uuidToString(user), "workspace_id": workspaceID, "missing": missing, "unavailable": unavailable})
}
