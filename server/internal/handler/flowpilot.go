package handler

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/flowpilot"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// MULT-92 v1.1 pipeline guardrails (custom). Both endpoints are auth-only and
// check workspace membership themselves so a non-member gets a 403 rather than
// the workspace middleware's 404; all guardrail logic lives in
// server/internal/custom/flowpilot and this file only bridges auth, the wakeup
// service and the event bus.
//
//   GET  /api/flowpilot/issues/{id}       — issue guardrail snapshot
//   POST /api/flowpilot/issues/{id}/sync  — reconcile missing wakeups and the
//                                           need-human-help breaker label

func (h *Handler) flowpilotActor(w http.ResponseWriter, r *http.Request) (flowpilot.Actor, db.Issue, bool) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return flowpilot.Actor{}, db.Issue{}, false
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return flowpilot.Actor{}, db.Issue{}, false
	}
	workspaceUUID, ok := parseUUIDOrBadRequest(w, h.resolveWorkspaceID(r), "workspace id")
	if !ok {
		return flowpilot.Actor{}, db.Issue{}, false
	}
	if _, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID:      userUUID,
		WorkspaceID: workspaceUUID,
	}); err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			slog.Warn("flowpilot: membership lookup failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
			return flowpilot.Actor{}, db.Issue{}, false
		}
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return flowpilot.Actor{}, db.Issue{}, false
	}
	issueUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "issue id")
	if !ok {
		return flowpilot.Actor{}, db.Issue{}, false
	}
	issue, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
		ID:          issueUUID,
		WorkspaceID: workspaceUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "issue not found")
			return flowpilot.Actor{}, db.Issue{}, false
		}
		slog.Warn("flowpilot: issue lookup failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load issue")
		return flowpilot.Actor{}, db.Issue{}, false
	}
	if !h.requireProjectVisible(w, r, util.UUIDToString(workspaceUUID), issue.ProjectID, http.StatusNotFound, "issue not found") {
		return flowpilot.Actor{}, db.Issue{}, false
	}
	return flowpilot.Actor{
		UserID:      userUUID,
		WorkspaceID: workspaceUUID,
		IssueID:     issue.ID,
	}, issue, true
}

func (h *Handler) flowpilotEndpoint() flowpilot.Endpoint {
	return flowpilot.Endpoint{
		Store: h.Queries,
		CreateWakeup: func(ctx context.Context, actor flowpilot.Actor, req flowpilot.WakeupRequest) error {
			svc := service.IssueWakeupService{Tasks: h.TaskService}
			_, err := svc.Save(ctx, actor.IssueID, actor.UserID, pgtype.UUID{}, pgtype.UUID{}, service.WakeupInput{
				AgentID:     req.AgentID,
				Instruction: req.Instruction,
				Kind:        "event",
				Mode:        "continuous",
				Condition:   req.Condition,
			})
			return err
		},
		LabelsChanged: h.publishFlowpilotLabelsChanged,
	}
}

// FlowpilotSnapshot returns the issue's guardrail snapshot.
func (h *Handler) FlowpilotSnapshot(w http.ResponseWriter, r *http.Request) {
	actor, _, ok := h.flowpilotActor(w, r)
	if !ok {
		return
	}
	h.flowpilotEndpoint().Snapshot(w, r, actor)
}

// FlowpilotSync reconciles the issue's guardrail wakeups and breaker label.
func (h *Handler) FlowpilotSync(w http.ResponseWriter, r *http.Request) {
	actor, _, ok := h.flowpilotActor(w, r)
	if !ok {
		return
	}
	h.flowpilotEndpoint().Sync(w, r, actor)
}

// ApplyFlowpilotStatusChange evaluates the circuit breaker after an issue
// status write and announces the need-human-help label when it attaches.
func (h *Handler) ApplyFlowpilotStatusChange(ctx context.Context, workspaceRaw, issueRaw, prevStatus, nextStatus string) {
	workspaceID, err := util.ParseUUID(workspaceRaw)
	if err != nil {
		return
	}
	issueID, err := util.ParseUUID(issueRaw)
	if err != nil {
		return
	}
	result, err := flowpilot.HandleStatusChange(ctx, h.Queries, workspaceID, issueID, prevStatus, nextStatus)
	if err != nil {
		if !errors.Is(err, flowpilot.ErrIssueNotFound) {
			slog.Warn("flowpilot: status change check failed", "error", err)
		}
		return
	}
	if !result.Active || !result.AttachedLabel {
		return
	}
	h.publishFlowpilotLabelsChanged(ctx, flowpilot.Actor{
		WorkspaceID: workspaceID,
		IssueID:     issueID,
	}, result.IssueRevision)
}

func (h *Handler) publishFlowpilotLabelsChanged(ctx context.Context, actor flowpilot.Actor, revision int64) {
	labels, err := h.Queries.ListLabelsByIssue(ctx, db.ListLabelsByIssueParams{
		IssueID:     actor.IssueID,
		WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		slog.Warn("flowpilot: reload labels after attach failed", "error", err)
		return
	}
	payload := map[string]any{
		"issue_id": uuidToString(actor.IssueID),
		"labels":   labelsToResponse(labels),
	}
	if revision > 0 {
		payload["issue_revision"] = revision
	}
	h.publish(protocol.EventIssueLabelsChanged, uuidToString(actor.WorkspaceID), "system", "", payload)
}
