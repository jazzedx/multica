package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// DefaultAssistantAgentKey is the agents.system_key of the built-in assistant
// agent a workspace falls back to when no per-kind binding is configured.
const DefaultAssistantAgentKey = "mika"

// workbenchAssistantBindingsSettingKey stores the per-kind agent bindings in
// workspace.settings as a JSON object: {"<kind>": "<agent uuid or empty>"}.
// An empty string overrides the legacy global key for that kind and falls back
// to the default Mika agent.
const workbenchAssistantBindingsSettingKey = "workbench_assistant_bindings"

// legacyWorkbenchAssistantAgentSettingKey is the single-assistant override a
// previous version wrote. It keeps working as a fallback for every kind that
// has no explicit entry in the per-kind map.
const legacyWorkbenchAssistantAgentSettingKey = "workbench_assistant_agent_id"

// ConfigStore is the slice of generated queries the configuration endpoint
// reads and writes. Every lookup is scoped to the workspace being configured.
type ConfigStore interface {
	GetMemberByUserAndWorkspace(ctx context.Context, arg db.GetMemberByUserAndWorkspaceParams) (db.Member, error)
	GetWorkspace(ctx context.Context, id pgtype.UUID) (db.Workspace, error)
	UpdateWorkspace(ctx context.Context, arg db.UpdateWorkspaceParams) (db.Workspace, error)
	GetAgentInWorkspace(ctx context.Context, arg db.GetAgentInWorkspaceParams) (db.Agent, error)
	GetAgentBySystemKey(ctx context.Context, arg db.GetAgentBySystemKeyParams) (db.Agent, error)
	GetAgentRuntime(ctx context.Context, id pgtype.UUID) (db.AgentRuntime, error)
	ListAgents(ctx context.Context, workspaceID pgtype.UUID) ([]db.Agent, error)
}

// ConfigEndpoint owns the per-kind assistant binding read/write API.
type ConfigEndpoint struct {
	Store ConfigStore
	// CanInvoke reports whether the acting member may trigger the agent. The
	// platform adapter injects the shared invocation gate here so this package
	// stays independent of the upstream handler.
	CanInvoke func(ctx context.Context, agent db.Agent, actor Actor) bool
}

type assistantBindingStatus struct {
	AssistantKind
	AgentID   string `json:"agentId,omitempty"`
	AgentName string `json:"agentName,omitempty"`
	Source    string `json:"source"`
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"`
	Retryable bool   `json:"retryable,omitempty"`
}

type selectableAgent struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Description   string `json:"description,omitempty"`
	RuntimeStatus string `json:"runtimeStatus,omitempty"`
	Available     bool   `json:"available"`
	Reason        string `json:"reason,omitempty"`
}

type assistantConfigResponse struct {
	DefaultAgentKey  string                   `json:"defaultAgentKey"`
	DefaultAgentID   string                   `json:"defaultAgentId,omitempty"`
	DefaultAgentName string                   `json:"defaultAgentName,omitempty"`
	DefaultAvailable bool                     `json:"defaultAvailable"`
	DefaultReason    string                   `json:"defaultReason,omitempty"`
	DefaultRetryable bool                     `json:"defaultRetryable,omitempty"`
	CanEdit          bool                     `json:"canEdit"`
	Assistants       []assistantBindingStatus `json:"assistants"`
	Agents           []selectableAgent        `json:"agents"`
}

// configuredAgentBindings decodes the per-kind binding map from workspace
// settings. Malformed settings are treated as unconfigured.
func configuredAgentBindings(settings []byte) map[string]string {
	if len(settings) == 0 {
		return map[string]string{}
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(settings, &raw); err != nil {
		return map[string]string{}
	}
	value, ok := raw[workbenchAssistantBindingsSettingKey]
	if !ok {
		return map[string]string{}
	}
	bindings := map[string]string{}
	if err := json.Unmarshal(value, &bindings); err != nil {
		return map[string]string{}
	}
	cleaned := make(map[string]string, len(bindings))
	for kind, id := range bindings {
		cleaned[strings.TrimSpace(kind)] = strings.TrimSpace(id)
	}
	return cleaned
}

// configuredAgentForKind returns the configured agent id for one kind,
// honoring an explicit empty value (cleared binding) over the legacy global
// override.
func configuredAgentForKind(settings []byte, kind string) string {
	if bindings := configuredAgentBindings(settings); bindings != nil {
		if value, ok := bindings[kind]; ok {
			return value
		}
	}
	if len(settings) == 0 {
		return ""
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(settings, &raw); err != nil {
		return ""
	}
	legacy, ok := raw[legacyWorkbenchAssistantAgentSettingKey]
	if !ok {
		return ""
	}
	var id string
	if err := json.Unmarshal(legacy, &id); err != nil {
		return ""
	}
	return strings.TrimSpace(id)
}

// ResolveBoundAssistant resolves one assistant kind's bound agent: the
// configured agent when present, otherwise the workspace's built-in Mika
// agent. It reports the source ("configured" or "default") and an Unavailable
// refusal when the agent is missing, archived, has no runtime or its runtime
// is offline.
func ResolveBoundAssistant(
	ctx context.Context,
	store ConfigStore,
	workspaceID pgtype.UUID,
	settings []byte,
	kind string,
) (db.Agent, string, *Unavailable) {
	configured := configuredAgentForKind(settings, kind)
	source := "default"
	var agent db.Agent
	var err error
	if configured != "" {
		source = "configured"
		agentUUID, parseErr := util.ParseUUID(configured)
		if parseErr != nil {
			return db.Agent{}, source, &Unavailable{Reason: reasonAssistantMissing}
		}
		agent, err = store.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{
			ID: agentUUID, WorkspaceID: workspaceID,
		})
	} else {
		agent, err = store.GetAgentBySystemKey(ctx, db.GetAgentBySystemKeyParams{
			WorkspaceID: workspaceID,
			SystemKey:   pgtype.Text{String: DefaultAssistantAgentKey, Valid: true},
		})
	}
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			if configured != "" {
				return db.Agent{}, source, &Unavailable{Reason: reasonAssistantMissing}
			}
			return db.Agent{}, source, &Unavailable{Reason: reasonAssistantUnconfigured}
		}
		slog.Warn("workbench assistant agent lookup failed", "workspace_id", util.UUIDToString(workspaceID), "kind", kind, "error", err)
		return db.Agent{}, source, &Unavailable{Reason: reasonUpstreamFailed, Retryable: true}
	}
	if agent.ArchivedAt.Valid {
		return db.Agent{}, source, &Unavailable{Reason: reasonAssistantDisabled}
	}
	if !agent.RuntimeID.Valid {
		return db.Agent{}, source, &Unavailable{Reason: reasonAssistantRuntimeDown, Retryable: true}
	}
	runtime, err := store.GetAgentRuntime(ctx, agent.RuntimeID)
	if err != nil || runtime.Status != "online" {
		return db.Agent{}, source, &Unavailable{Reason: reasonAssistantRuntimeDown, Retryable: true}
	}
	return agent, source, nil
}

// ResolveRequestedAssistant resolves an explicit agentId chosen in a chat
// picker. It only accepts an agent that belongs to the workspace, is not
// archived, and has an online runtime; the caller still verifies that the
// acting member may invoke it.
func ResolveRequestedAssistant(
	ctx context.Context,
	store ConfigStore,
	workspaceID pgtype.UUID,
	agentID string,
) (db.Agent, *Unavailable) {
	agentUUID, err := util.ParseUUID(strings.TrimSpace(agentID))
	if err != nil {
		return db.Agent{}, &Unavailable{Reason: reasonAssistantMissing}
	}
	agent, err := store.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{
		ID: agentUUID, WorkspaceID: workspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.Agent{}, &Unavailable{Reason: reasonAssistantMissing}
		}
		slog.Warn("workbench assistant agent lookup failed", "workspace_id", util.UUIDToString(workspaceID), "error", err)
		return db.Agent{}, &Unavailable{Reason: reasonUpstreamFailed, Retryable: true}
	}
	if agent.ArchivedAt.Valid {
		return db.Agent{}, &Unavailable{Reason: reasonAssistantDisabled}
	}
	if !agent.RuntimeID.Valid {
		return db.Agent{}, &Unavailable{Reason: reasonAssistantRuntimeDown, Retryable: true}
	}
	runtime, err := store.GetAgentRuntime(ctx, agent.RuntimeID)
	if err != nil || runtime.Status != "online" {
		return db.Agent{}, &Unavailable{Reason: reasonAssistantRuntimeDown, Retryable: true}
	}
	return agent, nil
}

func configCanEdit(role string) bool {
	return role == "owner" || role == "admin"
}

func (e ConfigEndpoint) memberFor(w http.ResponseWriter, r *http.Request, actor Actor) (db.Member, bool) {
	if e.Store == nil {
		writeError(w, http.StatusInternalServerError, "assistant config is unavailable")
		return db.Member{}, false
	}
	member, err := e.Store.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID: actor.UserID, WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusForbidden, "not a member of this workspace")
			return db.Member{}, false
		}
		writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
		return db.Member{}, false
	}
	return member, true
}

// Get returns the workspace's assistant kinds with their effective binding
// and the agents the acting member can pick from.
func (e ConfigEndpoint) Get(w http.ResponseWriter, r *http.Request, actor Actor) {
	member, ok := e.memberFor(w, r, actor)
	if !ok {
		return
	}
	response, err := e.load(r.Context(), actor, member)
	if err != nil {
		slog.Warn("workbench assistant config load failed", "workspace_id", util.UUIDToString(actor.WorkspaceID), "error", err)
		writeError(w, http.StatusInternalServerError, "failed to load workbench assistant config")
		return
	}
	writeJSON(w, http.StatusOK, response)
}

// Update sets or clears one assistant kind's agent binding. Only workspace
// owners and admins may change bindings; an empty agentId clears the binding
// so the kind falls back to the default Mika agent.
func (e ConfigEndpoint) Update(w http.ResponseWriter, r *http.Request, actor Actor) {
	member, ok := e.memberFor(w, r, actor)
	if !ok {
		return
	}
	if !configCanEdit(member.Role) {
		writeError(w, http.StatusForbidden, "only workspace owners or admins can change the assistant agent")
		return
	}
	var request struct {
		Kind    string `json:"kind"`
		AgentID string `json:"agentId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	request.Kind = strings.TrimSpace(request.Kind)
	request.AgentID = strings.TrimSpace(request.AgentID)
	if _, ok := assistantKindByID(request.Kind); !ok {
		writeError(w, http.StatusBadRequest, "unknown assistant kind")
		return
	}
	if request.AgentID != "" {
		agentUUID, err := util.ParseUUID(request.AgentID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "agentId must be a UUID")
			return
		}
		agent, err := e.Store.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{
			ID: agentUUID, WorkspaceID: actor.WorkspaceID,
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
		if e.CanInvoke != nil && !e.CanInvoke(r.Context(), agent, actor) {
			writeError(w, http.StatusBadRequest, "agent is not invokable by this member")
			return
		}
	}

	ws, err := e.Store.GetWorkspace(r.Context(), actor.WorkspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load workspace")
		return
	}
	settings := map[string]any{}
	if len(ws.Settings) > 0 {
		if err := json.Unmarshal(ws.Settings, &settings); err != nil {
			slog.Warn("workbench assistant config: workspace settings are not an object; rewriting", "workspace_id", util.UUIDToString(actor.WorkspaceID))
			settings = map[string]any{}
		}
	}
	bindings := configuredAgentBindings(ws.Settings)
	bindings[request.Kind] = request.AgentID
	encodedBindings, err := json.Marshal(bindings)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to encode assistant bindings")
		return
	}
	settings[workbenchAssistantBindingsSettingKey] = json.RawMessage(encodedBindings)
	encoded, err := json.Marshal(settings)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to encode workspace settings")
		return
	}
	if _, err := e.Store.UpdateWorkspace(r.Context(), db.UpdateWorkspaceParams{
		ID:       actor.WorkspaceID,
		Settings: encoded,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update workspace settings")
		return
	}
	response, err := e.load(r.Context(), actor, member)
	if err != nil {
		slog.Warn("workbench assistant config reload failed", "workspace_id", util.UUIDToString(actor.WorkspaceID), "error", err)
		writeError(w, http.StatusInternalServerError, "failed to load workbench assistant config")
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (e ConfigEndpoint) load(ctx context.Context, actor Actor, member db.Member) (assistantConfigResponse, error) {
	response := assistantConfigResponse{
		DefaultAgentKey: DefaultAssistantAgentKey,
		CanEdit:         configCanEdit(member.Role),
		Assistants:      make([]assistantBindingStatus, 0, len(AssistantKinds)),
		Agents:          []selectableAgent{},
	}
	ws, err := e.Store.GetWorkspace(ctx, actor.WorkspaceID)
	if err != nil {
		return response, err
	}
	defaultAgent, _, defaultUnavailable := ResolveBoundAssistant(ctx, e.Store, actor.WorkspaceID, nil, "")
	if defaultUnavailable != nil {
		response.DefaultReason = defaultUnavailable.Reason
		response.DefaultRetryable = defaultUnavailable.Retryable
		if defaultAgent.ID.Valid {
			response.DefaultAgentID = util.UUIDToString(defaultAgent.ID)
			response.DefaultAgentName = defaultAgent.Name
		}
	} else if e.CanInvoke != nil && !e.CanInvoke(ctx, defaultAgent, actor) {
		response.DefaultReason = reasonAssistantNotInvokable
		response.DefaultAgentID = util.UUIDToString(defaultAgent.ID)
		response.DefaultAgentName = defaultAgent.Name
	} else {
		response.DefaultAvailable = true
		response.DefaultAgentID = util.UUIDToString(defaultAgent.ID)
		response.DefaultAgentName = defaultAgent.Name
	}
	for _, kind := range AssistantKinds {
		status := assistantBindingStatus{AssistantKind: kind, Source: "default"}
		agent, source, unavailable := ResolveBoundAssistant(ctx, e.Store, actor.WorkspaceID, ws.Settings, kind.Kind)
		status.Source = source
		if unavailable != nil {
			status.Available = false
			status.Reason = unavailable.Reason
			status.Retryable = unavailable.Retryable
			if agent.ID.Valid {
				status.AgentID = util.UUIDToString(agent.ID)
				status.AgentName = agent.Name
			}
			if source == "configured" {
				// Keep showing which agent a failing binding points at when the
				// row could still be loaded (for example archived or offline).
				if configured := configuredAgentForKind(ws.Settings, kind.Kind); configured != "" && status.AgentID == "" {
					status.AgentID = configured
					if bound, lookupErr := e.Store.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{
						ID: mustParseUUID(configured), WorkspaceID: actor.WorkspaceID,
					}); lookupErr == nil {
						status.AgentName = bound.Name
					}
				}
			}
		} else {
			status.AgentID = util.UUIDToString(agent.ID)
			status.AgentName = agent.Name
			if e.CanInvoke != nil && !e.CanInvoke(ctx, agent, actor) {
				status.Available = false
				status.Reason = reasonAssistantNotInvokable
			} else {
				status.Available = true
			}
		}
		response.Assistants = append(response.Assistants, status)
	}

	agents, err := e.Store.ListAgents(ctx, actor.WorkspaceID)
	if err != nil {
		return response, err
	}
	runtimes := map[string]string{}
	for _, agent := range agents {
		if agent.ArchivedAt.Valid {
			continue
		}
		if e.CanInvoke != nil && !e.CanInvoke(ctx, agent, actor) {
			continue
		}
		item := selectableAgent{ID: util.UUIDToString(agent.ID), Name: agent.Name, Description: agent.Description}
		if !agent.RuntimeID.Valid {
			item.RuntimeStatus = "offline"
			item.Reason = reasonAssistantRuntimeDown
		} else {
			runtimeKey := util.UUIDToString(agent.RuntimeID)
			status, cached := runtimes[runtimeKey]
			if !cached {
				runtime, runtimeErr := e.Store.GetAgentRuntime(ctx, agent.RuntimeID)
				if runtimeErr != nil || runtime.Status == "" {
					status = "offline"
				} else {
					status = runtime.Status
				}
				runtimes[runtimeKey] = status
			}
			item.RuntimeStatus = status
			item.Available = status == "online"
			if !item.Available {
				item.Reason = reasonAssistantRuntimeDown
			}
		}
		response.Agents = append(response.Agents, item)
	}
	return response, nil
}

func mustParseUUID(raw string) pgtype.UUID {
	parsed, err := util.ParseUUID(raw)
	if err != nil {
		return pgtype.UUID{}
	}
	return parsed
}
