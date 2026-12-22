package handler

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/dispatch"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// sharedLeaderRefusal is the reason a write reports when directSquadLeader
// found no copy of a squad's shared leader for the caller, or "" when it did.
func sharedLeaderRefusal(err error) DispatchReasonCode {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, errWorkflowSquadSetup):
		return dispatch.ReasonSharedAgentSetupRequired
	case errors.Is(err, agentinvoke.ErrDefinitionUnavailable):
		return dispatch.ReasonSharedAgentUnavailable
	case errors.Is(err, errWorkflowSquadAccess):
		return ReasonInvocationNotAllowed
	}
	return ReasonInternalError
}

// Like issueRunInvocationDeniedNotice, these name neither the person nor
// anything about their copies: every reader of the issue sees them.
const (
	sharedLeaderSetupNotice       = "This change did not start the squad: a shared agent leads it, and the person who made the change still has to set up one personal copy of that agent on their own computer. The squad will not start on its own when blockers finish. After choosing a computer for the shared agent, mention the squad in a comment to start it."
	sharedLeaderUnavailableNotice = "This change did not start the squad: the shared agent that leads it is not available to the person who made the change. The squad will not start on its own when blockers finish. Assign someone else, or ask the shared agent's author."
)

// sharedLeaderRefusedOutcome reports a write that would have started a squad
// but found no usable copy of its shared leader for the caller. The caller may
// well be allowed to run the squad, so neither the outcome nor the notice on
// the issue calls it a missing permission. It returns nil for every other
// write.
func (h *Handler) sharedLeaderRefusedOutcome(r *http.Request, issue db.Issue, trigger service.IssueRunTrigger, suppressRun bool, actorType, actorID string) *IssueRunOutcome {
	var notice string
	switch trigger.DeclineReason {
	case dispatch.ReasonSharedAgentSetupRequired:
		notice = sharedLeaderSetupNotice
	case dispatch.ReasonSharedAgentUnavailable:
		notice = sharedLeaderUnavailableNotice
	default:
		return nil
	}
	ctx := r.Context()
	// As for any declined run: the dependency rule must not start it later.
	if err := h.Queries.DismissIssueBlockerRelease(ctx, issue.ID); err != nil {
		slog.Warn("dismiss blocker release failed", "issue_id", uuidToString(issue.ID), "error", err)
	}
	if !suppressRun {
		h.noteTriggerFailure(ctx, issue, notice, pgtype.UUID{})
		// The person behind an agent run does not see its response.
		if actorType == "agent" && trigger.DeclineReason == dispatch.ReasonSharedAgentSetupRequired {
			h.notifyLeaderSetup(r, issue, actorType, actorID)
		}
	}
	return &IssueRunOutcome{
		TargetType: issue.AssigneeType.String,
		TargetID:   uuidToString(issue.AssigneeID),
		Status:     DispatchBlocked,
		ReasonCode: trigger.DeclineReason,
	}
}

// notifyLeaderSetup sends the person behind the request the inbox notice that
// links to the shared agent they have to set up.
func (h *Handler) notifyLeaderSetup(r *http.Request, issue db.Issue, actorType, actorID string) {
	ctx := r.Context()
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: issue.AssigneeID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return
	}
	source, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return
	}
	person := parseUUIDOrInvalid(h.invokeOriginatorFromRequest(r, actorType, actorID))
	h.notifyDefinitionSetup(ctx, issue, definitionSetup{user: person, source: source})
}

// leaderSharingEnded reports whether the squad's leader is no longer shared and
// the caller stands for a person who had a copy of it. Such a person may still
// name the squad; the write then answers that nothing runs.
func (h *Handler) leaderSharingEnded(r *http.Request, squad db.Squad) bool {
	source, err := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: squad.WorkspaceID})
	if err != nil || source.ShareDefinition {
		return false
	}
	_, err = h.directSquadLeader(r, source)
	return errors.Is(err, agentinvoke.ErrDefinitionUnavailable)
}

// refuseEndedLeader answers a request that needs the leader to run now.
func (h *Handler) refuseEndedLeader(w http.ResponseWriter, r *http.Request, squad db.Squad) bool {
	if !h.leaderSharingEnded(r, squad) {
		return false
	}
	h.writeDispatchBlocked(w, http.StatusForbidden, ReasonSharedAgentUnavailable)
	return true
}
