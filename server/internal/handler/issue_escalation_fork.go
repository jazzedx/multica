package handler

import (
	"context"
	"errors"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// escalationRun decides whether a stuck sub-issue starts a run on its parent,
// choosing a shared agent's personal copy with the same rules as the wakeup
// sent when sub-issues finish. The enqueue must use the returned context: it
// carries the person the run is for. When the parent's own agent stopped the
// sub-issue, it already knows, and a run it could not get is not explained.
func (h *Handler) escalationRun(ctx context.Context, parent db.Issue, actorType, actorID string) (context.Context, service.IssueRunTrigger, bool) {
	runCtx, run, err := h.IssueService.ResolveSystemEvent(ctx, parent)
	if err != nil {
		slog.Warn("stuck sub-issue not escalated: resolving the parent's agent failed", "parent_id", uuidToString(parent.ID), "error", err)
		return ctx, service.IssueRunTrigger{}, false
	}
	trigger, ok := h.IssueService.WillEnqueueRun(runCtx, service.IssueTriggerInput{
		Issue:           parent,
		PrevStatus:      parent.Status,
		AssigneeChanged: true,
	}, run.Probe)
	if !ok && run.Shared() && escalationBlocked(trigger.DeclineReason) && !(actorType == "agent" && h.runsIssue(ctx, parent, parseUUIDOrInvalid(actorID))) {
		reason := trigger.DeclineReason
		if run.Refusal != nil {
			reason = run.Reason
		}
		h.escalationNotStarted(ctx, parent, run.Person, reason)
		h.askForLeaderSetup(ctx, parent, run)
	}
	return runCtx, trigger, ok
}

// runsIssue reports whether the agent is the issue's assignee, or the leader of
// its squad or a copy of that leader.
func (h *Handler) runsIssue(ctx context.Context, issue db.Issue, agentID pgtype.UUID) bool {
	if issue.AssigneeType.String == "agent" {
		return issue.AssigneeID == agentID
	}
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: issue.AssigneeID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return false
	}
	agent, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: agentID, WorkspaceID: issue.WorkspaceID})
	return err == nil && agentinvoke.IsLeaderOrCopy(squad, agent)
}

// escalationBlocked separates an agent that cannot run from a parent that is
// parked, waiting or closed: such a parent starts nothing for anybody, so
// there is nothing to explain. WillEnqueueRun judges the parent first.
func escalationBlocked(reason DispatchReasonCode) bool {
	return reason != "" && reason != ReasonDeferred && reason != ReasonIssueInTriage
}

// dispatchEscalation starts the run on the context escalationRun returned, and
// records why when a shared agent's run is refused at the last step.
func (h *Handler) dispatchEscalation(ctx context.Context, parent db.Issue, trigger service.IssueRunTrigger, note string) {
	status, reason := h.dispatchIssueRun(ctx, parent, trigger, "system", "", note)
	if person := service.SystemEventPerson(ctx, parent.ID); status == DispatchBlocked && person.Valid {
		h.escalationNotStarted(ctx, parent, person, reason)
	}
}

// escalationNotStarted leaves the reason on the parent's timeline, where the
// wakeup for finished sub-issues leaves its own: nobody waits for an answer.
func (h *Handler) escalationNotStarted(ctx context.Context, parent db.Issue, person pgtype.UUID, reason DispatchReasonCode) {
	slog.Info("stuck sub-issue not escalated: the parent's shared agent did not start",
		"parent_id", uuidToString(parent.ID), "person_id", uuidToString(person), "reason_code", string(reason))
	if err := (&service.IssueWakeupService{Tasks: h.TaskService}).RecordEscalationNotStarted(ctx, parent, reason); err != nil {
		slog.Warn("stuck sub-issue: timeline entry failed", "parent_id", uuidToString(parent.ID), "error", err)
	}
}

// askForLeaderSetup sends the usual setup notice to a person who only has to
// choose one computer for the squad's leader.
func (h *Handler) askForLeaderSetup(ctx context.Context, parent db.Issue, run service.SystemEventRun) {
	setup := errors.Is(run.Refusal, agentinvoke.ErrSetupRequired) || errors.Is(run.Refusal, agentinvoke.ErrBindingConflict)
	if !setup || parent.AssigneeType.String != "squad" {
		return
	}
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: parent.AssigneeID, WorkspaceID: parent.WorkspaceID})
	if err != nil {
		return
	}
	source, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: parent.WorkspaceID})
	if err != nil {
		return
	}
	h.notifyDefinitionSetup(ctx, parent, definitionSetup{user: run.Person, source: source})
}
