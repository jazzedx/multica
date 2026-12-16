package handler

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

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

// agentAccessDecision is the outcome of canSetAgentInvocationAccess.
type agentAccessDecision int

const (
	agentAccessDenied agentAccessDecision = iota
	agentAccessAllowed
	// agentAccessComposioOwnerOnly: the caller could change access of an
	// agent on a self-hosted machine, but the agent mounts its owner's
	// Composio connection, so only the owner may.
	agentAccessComposioOwnerOnly
)

// agentAccessComposioOwnerOnlyCode is the machine-readable code of the 403 an
// admin gets for agentAccessComposioOwnerOnly.
const agentAccessComposioOwnerOnlyCode = "agent_access_composio_owner_only"

// canSetAgentInvocationAccess decides whether the request may change who can
// invoke agent (permission_mode / invocation_targets): its owner, or a
// workspace owner/admin when the agent runs on a self-hosted machine both
// before and after this update (targetRuntimeID is the runtime the update
// binds, or agent.RuntimeID when it does not move the agent). Agents on
// personal computers stay owner-only.
//
// Any agent with a non-empty Composio toolkit allowlist also stays
// owner-only: that overlay mounts the agent owner's own Composio connection
// for everyone who may invoke the agent (MUL-3963), so only the owner may
// decide who that is. This holds whether or not Composio apps are on right
// now, since the stored allowlist takes effect as soon as they are. The
// Composio check runs last, so agentAccessComposioOwnerOnly means it is the
// only thing standing in the admin's way.
//
// Accepted consequence: an admin may still move a teammate's agent onto a
// self-hosted machine in one request, change its access in another and move
// it back, because rebinding agents is ordinary admin agent management.
func (h *Handler) canSetAgentInvocationAccess(r *http.Request, agent db.Agent, targetRuntimeID pgtype.UUID) agentAccessDecision {
	if h.requestIsUser(r, agent.OwnerID) {
		return agentAccessAllowed
	}
	if !agent.RuntimeID.Valid || !targetRuntimeID.Valid {
		return agentAccessDenied
	}
	member, err := h.getWorkspaceMember(r.Context(), requestUserID(r), uuidToString(agent.WorkspaceID))
	if err != nil {
		return agentAccessDenied
	}
	if !roleAllowed(member.Role, "owner", "admin") || !h.requestIsUser(r, member.UserID) {
		return agentAccessDenied
	}
	runtimeIDs := []pgtype.UUID{agent.RuntimeID}
	if targetRuntimeID != agent.RuntimeID {
		runtimeIDs = append(runtimeIDs, targetRuntimeID)
	}
	for _, runtimeID := range runtimeIDs {
		rt, err := h.Queries.GetAgentRuntimeForWorkspace(r.Context(), db.GetAgentRuntimeForWorkspaceParams{
			ID:          runtimeID,
			WorkspaceID: agent.WorkspaceID,
		})
		if err != nil {
			return agentAccessDenied
		}
		// Owning the runtime is not enough: on a personal computer the
		// runtime owner never manages a teammate's agent, so only the
		// machine kind counts.
		selfHosted, err := h.runtimeOnSelfHostedMachine(r.Context(), rt)
		if err != nil {
			slog.Warn("resolve machine kind failed; denying admin agent access change",
				"error", err, "agent_id", uuidToString(agent.ID))
			return agentAccessDenied
		}
		if !selfHosted {
			return agentAccessDenied
		}
	}
	if len(agent.ComposioToolkitAllowlist) > 0 {
		return agentAccessComposioOwnerOnly
	}
	return agentAccessAllowed
}
