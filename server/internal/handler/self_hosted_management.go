package handler

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Self-hosted cloud machines have no human owner to manage them, so the
// workspace's owners and admins stand in for the runtime owner there. Every
// runtime operation reserved to the runtime owner goes through
// canManageRuntimeAsOwner; personal computers keep the owner-only rule.

// runtimeOnSelfHostedMachine reports whether rt runs on a machine whose
// effective kind is self_hosted, resolved exactly like the machine field on
// runtime list rows (effectiveMachineKind).
//
// It reads through the pool even on paths that hold the runtime access-change
// lock (updateRuntimeAccessIfNoDependencies, RevokeRuntimeWorkspaceAccess).
// A kind change commits without that lock, and the kind may be inferred with
// no workspace_machine row to lock, so an admin's change can still land just
// after a machine is set back to personal. That race is accepted, like the
// same unlocked read in qoderManagesRuntime.
func (h *Handler) runtimeOnSelfHostedMachine(ctx context.Context, rt db.AgentRuntime) (bool, error) {
	if !isWorkspaceMachineRuntime(rt.DaemonID, rt.RuntimeMode) {
		return false, nil
	}
	override, err := h.Queries.GetWorkspaceMachineKind(ctx, db.GetWorkspaceMachineKindParams{
		WorkspaceID: rt.WorkspaceID,
		DaemonID:    rt.DaemonID.String,
	})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return false, err
	}
	ownedByServiceAccount := false
	if kind, _ := effectiveMachineKind(override, false); kind != machineKindSelfHosted && rt.OwnerID.Valid {
		serviceUsers, err := h.workspaceServiceAccountUserIDs(ctx, rt.WorkspaceID)
		if err != nil {
			return false, err
		}
		_, ownedByServiceAccount = serviceUsers[rt.OwnerID]
	}
	kind, _ := effectiveMachineKind(override, ownedByServiceAccount)
	return kind == machineKindSelfHosted, nil
}

// managesRuntimeAsOwner is the shared rule for runtime operations reserved to
// the runtime owner: the owner, or a workspace owner/admin when the runtime
// runs on a self-hosted machine. actsAsMember must say whether the request
// acts as member alone (requestIsUser): an agent run someone else triggered
// never exercises its runtime owner's or an admin's authority.
func (h *Handler) managesRuntimeAsOwner(ctx context.Context, member db.Member, actsAsMember bool, rt db.AgentRuntime) bool {
	if !actsAsMember || !member.UserID.Valid {
		return false
	}
	if rt.OwnerID.Valid && rt.OwnerID == member.UserID {
		return true
	}
	if !roleAllowed(member.Role, "owner", "admin") || rt.WorkspaceID != member.WorkspaceID {
		return false
	}
	selfHosted, err := h.runtimeOnSelfHostedMachine(ctx, rt)
	if err != nil {
		slog.Warn("resolve machine kind failed; denying admin runtime management",
			"error", err, "runtime_id", uuidToString(rt.ID))
		return false
	}
	return selfHosted
}

// canManageRuntimeAsOwner applies managesRuntimeAsOwner to an HTTP request.
func (h *Handler) canManageRuntimeAsOwner(r *http.Request, member db.Member, rt db.AgentRuntime) bool {
	return h.managesRuntimeAsOwner(r.Context(), member, h.requestIsUser(r, member.UserID), rt)
}
