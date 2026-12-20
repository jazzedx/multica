package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type fakeConfigStore struct {
	member       db.Member
	memberErr    error
	workspace    db.Workspace
	agents       map[string]db.Agent
	runtimes     map[string]db.AgentRuntime
	updatedBytes []byte
}

func (s *fakeConfigStore) GetMemberByUserAndWorkspace(_ context.Context, _ db.GetMemberByUserAndWorkspaceParams) (db.Member, error) {
	if s.memberErr != nil {
		return db.Member{}, s.memberErr
	}
	return s.member, nil
}

func (s *fakeConfigStore) GetWorkspace(_ context.Context, _ pgtype.UUID) (db.Workspace, error) {
	if s.updatedBytes != nil {
		s.workspace.Settings = s.updatedBytes
	}
	return s.workspace, nil
}

func (s *fakeConfigStore) UpdateWorkspace(_ context.Context, arg db.UpdateWorkspaceParams) (db.Workspace, error) {
	s.updatedBytes = arg.Settings
	s.workspace.Settings = arg.Settings
	return s.workspace, nil
}

func (s *fakeConfigStore) GetAgentInWorkspace(_ context.Context, arg db.GetAgentInWorkspaceParams) (db.Agent, error) {
	if agent, ok := s.agents[util.UUIDToString(arg.ID)]; ok {
		return agent, nil
	}
	return db.Agent{}, pgx.ErrNoRows
}

func (s *fakeConfigStore) GetAgentBySystemKey(_ context.Context, arg db.GetAgentBySystemKeyParams) (db.Agent, error) {
	for _, agent := range s.agents {
		if agent.SystemKey.Valid && agent.SystemKey.String == arg.SystemKey.String {
			return agent, nil
		}
	}
	return db.Agent{}, pgx.ErrNoRows
}

func (s *fakeConfigStore) GetAgentRuntime(_ context.Context, id pgtype.UUID) (db.AgentRuntime, error) {
	if runtime, ok := s.runtimes[util.UUIDToString(id)]; ok {
		return runtime, nil
	}
	return db.AgentRuntime{}, errors.New("runtime not found")
}

func (s *fakeConfigStore) ListAgents(_ context.Context, _ pgtype.UUID) ([]db.Agent, error) {
	out := make([]db.Agent, 0, len(s.agents))
	for _, agent := range s.agents {
		out = append(out, agent)
	}
	return out, nil
}

func newConfigFixture(t *testing.T, role string) (*fakeConfigStore, Actor) {
	t.Helper()
	workspaceID := mustUUID(t, testWorkspaceID)
	userID := mustUUID(t, testUserID)
	mikaID := mustUUID(t, "33333333-3333-3333-3333-333333333333")
	runtimeID := mustUUID(t, "44444444-4444-4444-4444-444444444444")
	store := &fakeConfigStore{
		member:    db.Member{UserID: userID, WorkspaceID: workspaceID, Role: role},
		workspace: db.Workspace{ID: workspaceID, Settings: []byte(`{}`)},
		agents:    map[string]db.Agent{},
		runtimes:  map[string]db.AgentRuntime{},
	}
	store.agents[util.UUIDToString(mikaID)] = db.Agent{
		ID:        mikaID,
		Name:      "Mika",
		RuntimeID: runtimeID,
		SystemKey: pgtype.Text{String: DefaultAssistantAgentKey, Valid: true},
	}
	store.runtimes[util.UUIDToString(runtimeID)] = db.AgentRuntime{ID: runtimeID, Status: "online"}
	return store, Actor{UserID: userID, WorkspaceID: workspaceID}
}

func TestConfigEndpointReadsAndUpdatesPerKindBindings(t *testing.T) {
	store, actor := newConfigFixture(t, "admin")
	endpoint := ConfigEndpoint{Store: store}

	req := testutil.JSONRequest(http.MethodGet, "/api/workbench/assistant/config", nil)
	var config assistantConfigResponse
	testutil.Call(t, func(w http.ResponseWriter, r *http.Request) {
		endpoint.Get(w, r, actor)
	}, req).Want(http.StatusOK).JSON(&config)
	if !config.CanEdit {
		t.Fatal("admin should be allowed to edit bindings")
	}
	if len(config.Assistants) != len(AssistantKinds) {
		t.Fatalf("assistants = %d, want %d", len(config.Assistants), len(AssistantKinds))
	}
	for _, item := range config.Assistants {
		if item.Source != "default" || !item.Available || item.AgentName != "Mika" {
			t.Fatalf("assistant %s = %+v, want default available Mika", item.Kind, item)
		}
	}
	if len(config.Agents) != 1 || config.Agents[0].Name != "Mika" || !config.Agents[0].Available {
		t.Fatalf("agents = %+v, want selectable online Mika", config.Agents)
	}

	// Clear one kind explicitly: it stays bound to the default Mika.
	updateReq := testutil.JSONRequest(http.MethodPut, "/api/workbench/assistant/config", map[string]any{
		"kind": KindRequirementAnalysis, "agentId": "",
	})
	var updated assistantConfigResponse
	testutil.Call(t, func(w http.ResponseWriter, r *http.Request) {
		endpoint.Update(w, r, actor)
	}, updateReq).Want(http.StatusOK).JSON(&updated)
	for _, item := range updated.Assistants {
		if item.Kind != KindRequirementAnalysis {
			continue
		}
		if item.Source != "default" || !item.Available {
			t.Fatalf("cleared binding = %+v, want default available", item)
		}
	}
	var stored map[string]any
	if err := json.Unmarshal(store.updatedBytes, &stored); err != nil {
		t.Fatalf("update did not write valid settings: %v", err)
	}
	bindings, _ := stored[workbenchAssistantBindingsSettingKey].(map[string]any)
	if bindings == nil {
		t.Fatalf("settings = %s, want per-kind bindings map", string(store.updatedBytes))
	}
	if value, ok := bindings[KindRequirementAnalysis]; !ok || value != "" {
		t.Fatalf("bindings = %v, want explicit empty requirement_analysis entry", bindings)
	}
}

func TestConfigEndpointRejectsNonAdminAndUnknownKind(t *testing.T) {
	store, actor := newConfigFixture(t, "member")
	endpoint := ConfigEndpoint{Store: store}

	memberReq := testutil.JSONRequest(http.MethodPut, "/api/workbench/assistant/config", map[string]any{
		"kind": KindGapScan, "agentId": "",
	})
	testutil.Call(t, func(w http.ResponseWriter, r *http.Request) {
		endpoint.Update(w, r, actor)
	}, memberReq).Want(http.StatusForbidden)

	adminStore, adminActor := newConfigFixture(t, "owner")
	adminEndpoint := ConfigEndpoint{Store: adminStore}
	badKind := testutil.JSONRequest(http.MethodPut, "/api/workbench/assistant/config", map[string]any{
		"kind": "not_a_kind", "agentId": "",
	})
	testutil.Call(t, func(w http.ResponseWriter, r *http.Request) {
		adminEndpoint.Update(w, r, adminActor)
	}, badKind).Want(http.StatusBadRequest)
}
