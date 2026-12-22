package handler

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Codes of the saves that sharing refuses. Clients word them by code; the CLI
// prints the message.
const (
	codeQuickActionSharedAgent = "quick_action_shared_agent"
)

// quickActionTargetPublic reports whether every member may use the target of a
// public quick action. A shared agent itself runs only for its author, so it is
// never public as a direct target; a squad it leads is, because each member's
// own copy leads there. quickActionCatalog.resolve must agree with this.
func (h *Handler) quickActionTargetPublic(ctx context.Context, target quickActionTarget) bool {
	if target.MentionType == "agent" && target.Agent.ShareDefinition {
		return false
	}
	return h.agentInvocableByEveryone(ctx, target.Agent)
}

// quickActionBindingCheck reports whether an update has to judge the target
// again, and for which visibility. An action whose target was shared after it
// was saved can still be renamed or archived; it is judged once it points
// elsewhere, is offered to everyone, or is restored. Nobody can run an archived
// action, so a new target only has to exist there, as for a private one.
func quickActionBindingCheck(existing db.QuickAction, assigneeType string, assigneeID pgtype.UUID, visibility string, status *string) (check bool, as string) {
	next := existing.Status
	if status != nil {
		next = *status
	}
	retargeted := assigneeType != existing.AssigneeType || assigneeID != existing.AssigneeID
	if next == "archived" {
		return retargeted, "private"
	}
	return retargeted || (visibility == "public" && existing.Visibility != "public") || next != existing.Status, visibility
}

// writeQuickActionNotPublic answers the refusal of a public quick action whose
// target not every member may run.
func writeQuickActionNotPublic(w http.ResponseWriter, target quickActionTarget) {
	if target.MentionType == "agent" && target.Agent.ShareDefinition {
		writeErrorCode(w, http.StatusBadRequest, codeQuickActionSharedAgent, "a shared agent runs directly only for its author, so a public quick action cannot use it; choose a squad it leads, or set this action to private and choose your own copy")
		return
	}
	writeError(w, http.StatusBadRequest, "a public quick action must use an agent every workspace member can trigger; make the agent public or set this action to private")
}

// allowQuickAction is the invoke gate of a quick action. It answers the refusal
// itself. For a squad led by a shared agent a member is judged by the copy that
// will lead for them. An agent run is still judged by the leader itself: the
// comment a quick action posts carries no run, so it could not start a copy.
func (h *Handler) allowQuickAction(w http.ResponseWriter, r *http.Request, qa db.QuickAction, target quickActionTarget, actorType, actorID, originatorUserID, workspaceID string) bool {
	if qa.AssigneeType == "" {
		return true
	}
	agent := target.Agent
	if qa.AssigneeType == "squad" && actorType == "member" {
		leader, err := h.directSquadLeader(r, agent)
		switch {
		case err == nil:
			agent = leader
		case errors.Is(err, errWorkflowSquadSetup):
			h.writeDispatchBlocked(w, http.StatusConflict, ReasonAgentRuntimeRequired)
			return false
		case errors.Is(err, errWorkflowSquadAccess):
			// No copy may lead for this caller; the leader itself still runs
			// for its author, and the check below refuses everybody else.
		default:
			slog.Warn("resolve quick action squad leader failed", append(logger.RequestAttrs(r), "error", err, "quick_action_id", uuidToString(qa.ID))...)
			writeError(w, http.StatusInternalServerError, "failed to resolve the squad leader")
			return false
		}
	}
	if !h.canInvokeAgent(r.Context(), agent, actorType, actorID, originatorUserID, workspaceID) {
		h.writeDispatchBlocked(w, http.StatusForbidden, ReasonInvocationNotAllowed)
		return false
	}
	return true
}

// withDirectUseBlockers adds public quick actions and chat bots to the places
// that keep an agent from being shared.
func withDirectUseBlockers(ctx context.Context, q *db.Queries, agent db.Agent, blockers []db.ListAgentDefinitionShareBlockersRow) ([]db.ListAgentDefinitionShareBlockersRow, error) {
	rows, err := q.ListAgentDirectUseShareBlockers(ctx, db.ListAgentDirectUseShareBlockersParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID})
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		blockers = append(blockers, db.ListAgentDefinitionShareBlockersRow(row))
	}
	return blockers, nil
}
