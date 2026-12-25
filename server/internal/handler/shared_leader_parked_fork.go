package handler

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/dispatch"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// What a member may do with a squad led by a shared agent before their own copy
// is ready.

// squadSetupPending reports whether the caller may use the squad's shared
// leader and only lacks a usable copy of it.
func (h *Handler) squadSetupPending(r *http.Request, squad db.Squad) bool {
	ctx := r.Context()
	source, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: squad.WorkspaceID})
	if err != nil {
		return false
	}
	if _, err = h.directSquadLeader(r, source); !errors.Is(err, errWorkflowSquadSetup) {
		return false
	}
	kind, actor := h.resolveActor(r, requestUserID(r), uuidToString(squad.WorkspaceID))
	return h.canUseSquadDefinition(ctx, source, parseUUIDOrInvalid(h.invokeOriginatorFromRequest(r, kind, actor)))
}

func (h *Handler) assigneeSquadSetupPending(r *http.Request, workspaceID pgtype.UUID, kind pgtype.Text, id pgtype.UUID) bool {
	if kind.String != "squad" || !id.Valid {
		return false
	}
	squad, err := h.Queries.GetSquadInWorkspace(r.Context(), db.GetSquadInWorkspaceParams{ID: id, WorkspaceID: workspaceID})
	return err == nil && !squad.ArchivedAt.Valid && h.squadSetupPending(r, squad)
}

// validateAssigneeForWrite is validateAssigneePair for a write that leaves the
// issue in status. A copy of the squad's shared leader is needed to run it, not
// to name the squad, so a write that starts no run does not ask for one. The
// write that starts the run later does.
func (h *Handler) validateAssigneeForWrite(r *http.Request, workspaceID pgtype.UUID, kind pgtype.Text, id pgtype.UUID, status string, suppressRun bool) (int, string) {
	ctx := r.Context()
	code, msg := h.validateAssigneePair(ctx, r, uuidToString(workspaceID), kind, id)
	if code != http.StatusConflict {
		return code, msg
	}
	startsNothing := suppressRun || issuestatus.IsParked(ctx, h.Queries, workspaceID, status) || issuestatus.IsTerminal(ctx, h.Queries, workspaceID, status)
	if startsNothing && h.assigneeSquadSetupPending(r, workspaceID, kind, id) {
		return 0, ""
	}
	return code, msg
}

// validateUpdatedAssignee is validateAssigneeForWrite for an update of prev. A
// workflow handoff keeps the strict check: its step names who runs it.
func (h *Handler) validateUpdatedAssignee(r *http.Request, prev db.Issue, params db.UpdateIssueParams, handoff *workflowHandoff, kind pgtype.Text, id pgtype.UUID, suppressRun bool) (int, string) {
	if handoff != nil {
		return h.validateAssigneePair(r.Context(), r, uuidToString(prev.WorkspaceID), kind, id)
	}
	status := prev.Status
	if params.Status.Valid {
		status = params.Status.String
	}
	return h.validateAssigneeForWrite(r, prev.WorkspaceID, kind, id, status, suppressRun)
}

// squadSetupLaterOutcome reports a write that was meant to start nothing as
// just that, although the caller has no copy to run yet. It returns nil for
// every other write.
func (h *Handler) squadSetupLaterOutcome(r *http.Request, issue db.Issue, trigger service.IssueRunTrigger, suppressRun bool) *IssueRunOutcome {
	reason := trigger.DeclineReason
	if suppressRun && reason == dispatch.ReasonSharedAgentSetupRequired {
		reason = ReasonRunSuppressed
	} else if reason != ReasonDeferred {
		return nil
	}
	if !h.assigneeSquadSetupPending(r, issue.WorkspaceID, issue.AssigneeType, issue.AssigneeID) {
		return nil
	}
	if reason == ReasonRunSuppressed {
		// As for any suppressed run: the dependency rule must not start it.
		if err := h.Queries.DismissIssueBlockerRelease(r.Context(), issue.ID); err != nil {
			slog.Warn("dismiss blocker release failed", "issue_id", uuidToString(issue.ID), "error", err)
		}
	}
	return &IssueRunOutcome{
		TargetType: issue.AssigneeType.String,
		TargetID:   uuidToString(issue.AssigneeID),
		Status:     DispatchDeferred,
		ReasonCode: reason,
	}
}
