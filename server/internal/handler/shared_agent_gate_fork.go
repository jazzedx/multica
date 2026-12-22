package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Codes of the saves that sharing refuses. Clients word them by code; the CLI
// prints the message.
const (
	codeQuickActionSharedAgent   = "quick_action_shared_agent"
	codeAutopilotSharedAgent     = "autopilot_shared_agent"
	codeAutopilotSharedSquad     = "autopilot_shared_squad"
	codeWorkflowStepPersonalCopy = "workflow_step_personal_copy"
	codeProjectLeadPersonalCopy  = "project_lead_personal_copy"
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

// codeQuickActionSharedSquad refuses a public quick action on a squad whose
// shared leader is not shared with the whole workspace.
const codeQuickActionSharedSquad = "quick_action_shared_squad"

// writeQuickActionNotPublic answers the refusal of a public quick action whose
// target not every member may run.
func writeQuickActionNotPublic(w http.ResponseWriter, target quickActionTarget) {
	if target.MentionType == "agent" && target.Agent.ShareDefinition {
		writeErrorCode(w, http.StatusBadRequest, codeQuickActionSharedAgent, "a shared agent runs directly only for its author, so a public quick action cannot use it; choose a squad it leads, or set this action to private and choose your own copy")
		return
	}
	if target.MentionType == "squad" && target.Agent.ShareDefinition {
		writeErrorCode(w, http.StatusBadRequest, codeQuickActionSharedSquad, "the shared agent leading this squad is not shared with the whole workspace, so a public quick action cannot use the squad; share the leader with the whole workspace, choose another squad, or set this action to private")
		return
	}
	writeError(w, http.StatusBadRequest, "a public quick action must use an agent every workspace member can trigger; make the agent public or set this action to private")
}

// refuseCopyHandlers refuses a workflow save that gives a step to a personal
// copy: it runs only for its owner, so everybody else's issues would stop
// there. A copy one of the saved steps already names is left alone, as in
// validateHandoffHandlers.
func (h *Handler) refuseCopyHandlers(ctx context.Context, w http.ResponseWriter, q *db.Queries, workspaceID pgtype.UUID, steps, previous []issueworkflow.Step) bool {
	for _, step := range steps {
		if step.Handler.Type != issueworkflow.HandlerAgent || slices.ContainsFunc(previous, func(p issueworkflow.Step) bool { return p.Handler == step.Handler }) {
			continue
		}
		id, err := parseUUIDString(step.Handler.ID)
		if err != nil {
			continue // validateHandoffHandlers names the problem
		}
		if h.refusePersonalCopy(ctx, w, q, workspaceID, id, codeWorkflowStepPersonalCopy, "a personal copy runs only for its owner and cannot handle a workflow step; choose the shared agent instead") {
			return true
		}
	}
	return false
}

// refuseCopyAsLead refuses to make a personal copy the lead of a project,
// whose workflow may hand steps to the lead.
func (h *Handler) refuseCopyAsLead(w http.ResponseWriter, r *http.Request, workspaceID pgtype.UUID, leadType pgtype.Text, leadID pgtype.UUID) bool {
	return leadType.String == "agent" && leadID.Valid &&
		h.refusePersonalCopy(r.Context(), w, h.Queries, workspaceID, leadID, codeProjectLeadPersonalCopy, "a personal copy runs only for its owner and cannot lead a project; choose the shared agent instead")
}

func (h *Handler) refusePersonalCopy(ctx context.Context, w http.ResponseWriter, q *db.Queries, workspaceID, agentID pgtype.UUID, code, message string) bool {
	agent, err := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: agentID, WorkspaceID: workspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return false // the caller decides about unknown agents
	}
	if err != nil {
		slog.Warn("load agent to check for a personal copy failed", "error", err, "agent_id", uuidToString(agentID))
		writeError(w, http.StatusInternalServerError, "failed to check the agent")
		return true
	}
	if !agent.DefinitionSourceID.Valid {
		return false
	}
	writeErrorCode(w, http.StatusBadRequest, code, message)
	return true
}

// issueWakeupListItem is a wakeup of the issue list with the reason it waits.
type issueWakeupListItem struct {
	db.ListIssueWakeupsRow
	HoldReason string `json:"hold_reason,omitempty"`
}

func (h *Handler) withWakeupHolds(ctx context.Context, workspaceID pgtype.UUID, rows []db.ListIssueWakeupsRow) ([]issueWakeupListItem, error) {
	ids := make([]pgtype.UUID, len(rows))
	for i, row := range rows {
		ids[i] = row.ID
	}
	holds, err := h.wakeupHolds(ctx, workspaceID, ids)
	if err != nil {
		return nil, err
	}
	items := make([]issueWakeupListItem, len(rows))
	for i, row := range rows {
		items[i] = issueWakeupListItem{ListIssueWakeupsRow: row, HoldReason: holds[row.ID]}
	}
	return items, nil
}

// withWorkspaceWakeupHolds adds hold_reason to the items of a workspace wakeup
// page, which the database builds as JSON.
func (h *Handler) withWorkspaceWakeupHolds(ctx context.Context, workspaceID pgtype.UUID, page []byte) ([]byte, error) {
	var listed struct {
		Items []struct {
			ID pgtype.UUID `json:"id"`
		} `json:"items"`
	}
	if err := json.Unmarshal(page, &listed); err != nil {
		return nil, err
	}
	ids := make([]pgtype.UUID, len(listed.Items))
	for i, item := range listed.Items {
		ids[i] = item.ID
	}
	holds, err := h.wakeupHolds(ctx, workspaceID, ids)
	if err != nil || len(holds) == 0 {
		return page, err
	}
	var fields map[string]json.RawMessage
	var items []map[string]json.RawMessage
	if err := json.Unmarshal(page, &fields); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(fields["items"], &items); err != nil {
		return nil, err
	}
	for i, id := range ids {
		if reason := holds[id]; reason != "" {
			items[i]["hold_reason"], _ = json.Marshal(reason)
		}
	}
	if fields["items"], err = json.Marshal(items); err != nil {
		return nil, err
	}
	return json.Marshal(fields)
}

func (h *Handler) wakeupHolds(ctx context.Context, workspaceID pgtype.UUID, ids []pgtype.UUID) (map[pgtype.UUID]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	return service.WakeupHoldReasons(ctx, h.Queries, workspaceID, ids)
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
		case errors.Is(err, agentinvoke.ErrDefinitionUnavailable):
			h.writeDispatchBlocked(w, http.StatusForbidden, ReasonSharedAgentUnavailable)
			return false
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
