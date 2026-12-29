package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/workbench"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// WorkbenchAssistantConfig returns the workspace's per-kind assistant agent
// bindings and the selectable agents. The endpoint lives in the custom
// workbench package; this handler only resolves the caller.
func (h *Handler) WorkbenchAssistantConfig(w http.ResponseWriter, r *http.Request) {
	actor, ok := h.workbenchRequestActor(w, r)
	if !ok {
		return
	}
	h.workbenchConfigEndpoint().Get(w, r, actor)
}

// WorkbenchAssistantConfigUpdate saves or clears one assistant kind's agent
// binding. Only workspace owners and admins may change it.
func (h *Handler) WorkbenchAssistantConfigUpdate(w http.ResponseWriter, r *http.Request) {
	actor, ok := h.workbenchRequestActor(w, r)
	if !ok {
		return
	}
	h.workbenchConfigEndpoint().Update(w, r, actor)
}

func (h *Handler) workbenchConfigEndpoint() workbench.ConfigEndpoint {
	return workbench.ConfigEndpoint{
		Store: h.Queries,
		CanInvoke: func(ctx context.Context, agent db.Agent, actor workbench.Actor) bool {
			return h.canInvokeAgent(ctx, agent, "member", util.UUIDToString(actor.UserID), "", util.UUIDToString(actor.WorkspaceID))
		},
	}
}

// workbenchAgentRunner implements workbench.AgentRunner on top of the task
// queue. The assistant runs as an ordinary queued agent task whose prompt is
// assembled by the workbench package.
type workbenchAgentRunner struct {
	h *Handler
}

func (h *Handler) workbenchRunner() workbench.AgentRunner {
	return &workbenchAgentRunner{h: h}
}

func (h *Handler) workbenchEndpoint() workbench.Endpoint {
	return workbench.Endpoint{
		Store:       h.Queries,
		Runner:      h.workbenchRunner(),
		Model:       h.LLM,
		Attachments: workbenchAttachmentLoader{h: h},
		ProjectGuard: func(w http.ResponseWriter, r *http.Request, workspaceID string, projectID pgtype.UUID) bool {
			return h.requireProjectVisible(w, r, workspaceID, projectID, http.StatusNotFound, "project not found")
		},
	}
}

func (r *workbenchAgentRunner) ResolveAssistant(ctx context.Context, actor workbench.Actor, kind string, agentID string) (workbench.AgentRef, *workbench.Unavailable) {
	h := r.h
	var agent db.Agent
	var unavailable *workbench.Unavailable
	if agentID != "" {
		agent, unavailable = workbench.ResolveRequestedAssistant(ctx, h.Queries, actor.WorkspaceID, agentID)
	} else {
		ws, err := h.Queries.GetWorkspace(ctx, actor.WorkspaceID)
		if err != nil {
			return workbench.AgentRef{}, &workbench.Unavailable{Reason: workbench.ReasonUpstreamFailed, Retryable: true}
		}
		agent, _, unavailable = workbench.ResolveBoundAssistant(ctx, h.Queries, actor.WorkspaceID, ws.Settings, kind)
	}
	if unavailable != nil {
		return workbench.AgentRef{}, unavailable
	}
	actorType, actorID := "member", util.UUIDToString(actor.UserID)
	if !h.canInvokeAgent(ctx, agent, actorType, actorID, "", util.UUIDToString(actor.WorkspaceID)) {
		return workbench.AgentRef{}, &workbench.Unavailable{Reason: workbench.ReasonAssistantNotInvokable}
	}
	if _, err := h.Queries.GetAgentRuntime(ctx, agent.RuntimeID); err != nil {
		return workbench.AgentRef{}, &workbench.Unavailable{Reason: workbench.ReasonUpstreamFailed, Retryable: true}
	}
	return workbench.AgentRef{ID: agent.ID, RuntimeID: agent.RuntimeID, Name: agent.Name}, nil
}

func (r *workbenchAgentRunner) EnqueueWorkbenchChat(ctx context.Context, req workbench.ChatTurnEnqueue) (workbench.ChatTurnReceipt, error) {
	h := r.h
	taskID, err := util.ParseUUID(req.TaskID)
	if err != nil {
		return workbench.ChatTurnReceipt{}, err
	}
	agent, err := h.Queries.GetAgent(ctx, req.Agent.ID)
	if err != nil {
		return workbench.ChatTurnReceipt{}, err
	}
	patch, err := json.Marshal(req.Context)
	if err != nil {
		return workbench.ChatTurnReceipt{}, err
	}
	task, session, err := h.TaskService.SendWorkbenchChatTurn(ctx, service.WorkbenchChatTurnParams{
		TaskID:          taskID,
		Agent:           agent,
		WorkspaceID:     req.WorkspaceID,
		InitiatorUserID: req.RequesterID,
		Title:           req.Title,
		Prompt:          req.Prompt,
		ContextPatch:    patch,
	})
	if err != nil {
		return workbench.ChatTurnReceipt{}, err
	}
	return workbench.ChatTurnReceipt{
		TaskID:        util.UUIDToString(task.ID),
		ChatSessionID: util.UUIDToString(session.ID),
	}, nil
}

func (r *workbenchAgentRunner) LoadTask(ctx context.Context, taskID string) (workbench.TaskState, error) {
	id, err := util.ParseUUID(taskID)
	if err != nil {
		return workbench.TaskState{}, workbench.ErrTaskNotFound
	}
	task, err := r.h.Queries.GetAgentTask(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return workbench.TaskState{}, workbench.ErrTaskNotFound
		}
		return workbench.TaskState{}, err
	}
	state := workbench.TaskState{
		ID:      util.UUIDToString(task.ID),
		Status:  task.Status,
		Context: append([]byte(nil), task.Context...),
		Result:  append([]byte(nil), task.Result...),
	}
	if task.Error.Valid {
		state.Error = task.Error.String
	}
	if task.FailureReason.Valid {
		state.FailureReason = task.FailureReason.String
	}
	return state, nil
}

func (r *workbenchAgentRunner) CancelTask(ctx context.Context, actor workbench.Actor, taskID string) error {
	id, err := util.ParseUUID(taskID)
	if err != nil {
		return nil
	}
	task, err := r.h.Queries.GetAgentTask(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return err
	}
	switch task.Status {
	case "completed", "failed", "cancelled":
		return nil
	}
	_, err = r.h.TaskService.CancelTaskWithResult(ctx, id, service.CancelTaskOptions{
		UserInitiated: true,
		CancelledBy:   service.TaskCancellationActor{Type: "member", ID: actor.UserID},
	})
	return err
}
