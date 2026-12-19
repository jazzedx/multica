package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/workbench"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// workbenchAssistantAgentSettingKey is the workspace.settings key holding the
// optional workbench assistant agent override. Empty or absent means the
// workspace's default assistant agent (Mika).
const workbenchAssistantAgentSettingKey = "workbench_assistant_agent_id"

// configuredWorkbenchAgentID reads the configured assistant agent override
// from workspace.settings.
func configuredWorkbenchAgentID(settings []byte) string {
	if len(settings) == 0 {
		return ""
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(settings, &raw); err != nil {
		return ""
	}
	value, ok := raw[workbenchAssistantAgentSettingKey]
	if !ok {
		return ""
	}
	var id string
	if err := json.Unmarshal(value, &id); err != nil {
		return ""
	}
	return strings.TrimSpace(id)
}

// WorkbenchAssistantConfig returns the workspace's effective assistant agent
// binding (configured override or the default Mika agent).
func (h *Handler) WorkbenchAssistantConfig(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	workspaceUUID, ok := parseUUIDOrBadRequest(w, h.resolveWorkspaceID(r), "workspace id")
	if !ok {
		return
	}
	if _, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID: userUUID, WorkspaceID: workspaceUUID,
	}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusForbidden, "not a member of this workspace")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
		return
	}
	response, err := h.loadWorkbenchAssistantConfig(r.Context(), workspaceUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load workbench assistant config")
		return
	}
	writeJSON(w, http.StatusOK, response)
}

type workbenchAssistantConfigResponse struct {
	DefaultAgentKey   string `json:"defaultAgentKey"`
	ConfiguredAgentID string `json:"configuredAgentId,omitempty"`
	AgentID           string `json:"agentId,omitempty"`
	AgentName         string `json:"agentName,omitempty"`
	Source            string `json:"source"`
	Available         bool   `json:"available"`
	Reason            string `json:"reason,omitempty"`
	Retryable         bool   `json:"retryable,omitempty"`
}

func (h *Handler) loadWorkbenchAssistantConfig(ctx context.Context, workspaceID pgtype.UUID) (workbenchAssistantConfigResponse, error) {
	response := workbenchAssistantConfigResponse{DefaultAgentKey: service.MikaSystemKey, Source: "default"}
	ws, err := h.Queries.GetWorkspace(ctx, workspaceID)
	if err != nil {
		return response, err
	}
	configured := configuredWorkbenchAgentID(ws.Settings)
	response.ConfiguredAgentID = configured
	agent, found, reason, retryable := h.resolveWorkbenchAssistantAgent(ctx, workspaceID, ws.Settings, false)
	if found {
		response.AgentID = util.UUIDToString(agent.ID)
		response.AgentName = agent.Name
		response.Source = "default"
		if configured != "" {
			response.Source = "configured"
		}
		response.Available = true
		return response, nil
	}
	response.Available = false
	response.Reason = reason
	response.Retryable = retryable
	return response, nil
}

// WorkbenchAssistantConfigUpdate saves the workspace's assistant agent binding.
// An empty agentId clears the override so the workspace falls back to Mika.
// Only workspace owners and admins may change it.
func (h *Handler) WorkbenchAssistantConfigUpdate(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	workspaceUUID, ok := parseUUIDOrBadRequest(w, h.resolveWorkspaceID(r), "workspace id")
	if !ok {
		return
	}
	member, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID: userUUID, WorkspaceID: workspaceUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusForbidden, "not a member of this workspace")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
		return
	}
	if !roleAllowed(member.Role, "owner", "admin") {
		writeError(w, http.StatusForbidden, "only workspace owners or admins can change the assistant agent")
		return
	}

	var request struct {
		AgentID string `json:"agentId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	request.AgentID = strings.TrimSpace(request.AgentID)
	if request.AgentID != "" {
		agentUUID, err := util.ParseUUID(request.AgentID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "agentId must be a UUID")
			return
		}
		agent, err := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{
			ID:          agentUUID,
			WorkspaceID: workspaceUUID,
		})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusNotFound, "agent not found")
				return
			}
			writeError(w, http.StatusInternalServerError, "failed to load agent")
			return
		}
		if agent.ArchivedAt.Valid {
			writeError(w, http.StatusBadRequest, "agent is archived")
			return
		}
	}

	ws, err := h.Queries.GetWorkspace(r.Context(), workspaceUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load workspace")
		return
	}
	settings := map[string]any{}
	if len(ws.Settings) > 0 {
		if err := json.Unmarshal(ws.Settings, &settings); err != nil {
			slog.Warn("workbench assistant config: workspace settings are not an object; rewriting", "workspace_id", util.UUIDToString(workspaceUUID))
			settings = map[string]any{}
		}
	}
	if request.AgentID == "" {
		delete(settings, workbenchAssistantAgentSettingKey)
	} else {
		settings[workbenchAssistantAgentSettingKey] = request.AgentID
	}
	encoded, err := json.Marshal(settings)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to encode workspace settings")
		return
	}
	if _, err := h.Queries.UpdateWorkspace(r.Context(), db.UpdateWorkspaceParams{
		ID:       workspaceUUID,
		Settings: encoded,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update workspace settings")
		return
	}
	response, err := h.loadWorkbenchAssistantConfig(r.Context(), workspaceUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load workbench assistant config")
		return
	}
	writeJSON(w, http.StatusOK, response)
}

// resolveWorkbenchAssistantAgent locates the bound assistant agent row for a
// workspace: the configured override, otherwise the workspace's Mika agent.
// It reports found=false with an unavailable reason when the agent cannot be
// used. checkReadiness controls runtime/online and invocation checks; config
// reads still report the binding even while the runtime is offline.
func (h *Handler) resolveWorkbenchAssistantAgent(ctx context.Context, workspaceID pgtype.UUID, settings []byte, checkReadiness bool) (db.Agent, bool, string, bool) {
	configured := configuredWorkbenchAgentID(settings)
	var agent db.Agent
	var err error
	if configured != "" {
		agentUUID, parseErr := util.ParseUUID(configured)
		if parseErr != nil {
			return db.Agent{}, false, workbench.ReasonAssistantUnconfigured, false
		}
		agent, err = h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{
			ID: agentUUID, WorkspaceID: workspaceID,
		})
	} else {
		agent, err = h.Queries.GetAgentBySystemKey(ctx, db.GetAgentBySystemKeyParams{
			WorkspaceID: workspaceID,
			SystemKey:   pgtype.Text{String: service.MikaSystemKey, Valid: true},
		})
	}
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.Agent{}, false, workbench.ReasonAssistantUnconfigured, false
		}
		slog.Warn("workbench assistant agent lookup failed", "workspace_id", util.UUIDToString(workspaceID), "error", err)
		return db.Agent{}, false, workbench.ReasonUpstreamFailed, true
	}
	if agent.ArchivedAt.Valid {
		return db.Agent{}, false, workbench.ReasonAssistantDisabled, false
	}
	if !agent.RuntimeID.Valid {
		return db.Agent{}, false, workbench.ReasonAssistantRuntimeDown, false
	}
	if !checkReadiness {
		return agent, true, "", false
	}
	runtime, err := h.Queries.GetAgentRuntime(ctx, agent.RuntimeID)
	if err != nil {
		return db.Agent{}, false, workbench.ReasonAssistantRuntimeDown, true
	}
	if runtime.Status != "online" {
		return db.Agent{}, false, workbench.ReasonAssistantRuntimeDown, true
	}
	return agent, true, "", false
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
		Store:  h.Queries,
		Runner: h.workbenchRunner(),
		ProjectGuard: func(w http.ResponseWriter, r *http.Request, workspaceID string, projectID pgtype.UUID) bool {
			return h.requireProjectVisible(w, r, workspaceID, projectID, http.StatusNotFound, "project not found")
		},
	}
}

func (r *workbenchAgentRunner) ResolveAssistant(ctx context.Context, actor workbench.Actor) (workbench.AgentRef, *workbench.Unavailable) {
	h := r.h
	ws, err := h.Queries.GetWorkspace(ctx, actor.WorkspaceID)
	if err != nil {
		slog.Warn("workbench assistant workspace lookup failed", "workspace_id", util.UUIDToString(actor.WorkspaceID), "error", err)
		return workbench.AgentRef{}, &workbench.Unavailable{Reason: workbench.ReasonUpstreamFailed, Retryable: true}
	}
	agent, found, reason, retryable := h.resolveWorkbenchAssistantAgent(ctx, actor.WorkspaceID, ws.Settings, true)
	if !found {
		return workbench.AgentRef{}, &workbench.Unavailable{Reason: reason, Retryable: retryable}
	}
	actorType, actorID := "member", util.UUIDToString(actor.UserID)
	if !h.canInvokeAgent(ctx, agent, actorType, actorID, "", util.UUIDToString(actor.WorkspaceID)) {
		return workbench.AgentRef{}, &workbench.Unavailable{Reason: workbench.ReasonAssistantNotInvokable}
	}
	return workbench.AgentRef{ID: agent.ID, RuntimeID: agent.RuntimeID, Name: agent.Name}, nil
}

func (r *workbenchAgentRunner) EnqueueTask(ctx context.Context, req workbench.TaskEnqueue) (string, error) {
	h := r.h
	id, err := util.ParseUUID(req.ID)
	if err != nil {
		return "", err
	}
	task, err := h.Queries.CreateQuickCreateTask(ctx, db.CreateQuickCreateTaskParams{
		ID:                id,
		AgentID:           req.Agent.ID,
		RuntimeID:         req.Agent.RuntimeID,
		Priority:          req.Priority,
		Context:           req.Context,
		OriginatorUserID:  req.RequesterID,
		AccountableUserID: req.RequesterID,
		OriginatorSource:  pgtype.Text{String: "direct_human", Valid: true},
	})
	if err != nil {
		return "", err
	}
	h.TaskService.NotifyTaskEnqueued(ctx, task)
	return util.UUIDToString(task.ID), nil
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
