package stationflow

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var errBoom = errors.New("boom")

func newUUID() pgtype.UUID {
	return pgtype.UUID{Bytes: uuid.New(), Valid: true}
}

// fakeStore is an in-memory stand-in for the generated query set: it keeps the
// rows Ensure reads and writes, mints ids the way the database does, and
// enforces the two uniqueness rules seeding can trip over — a status is unique
// on key and on lower(name) within a workspace, and so is an agent's name.
type fakeStore struct {
	statuses  []db.IssueStatus
	agents    []db.Agent
	workflows []db.IssueWorkflow
	projects  []db.Project
	locks     int
	failOn    string
}

func (f *fakeStore) fail(method string) error {
	if f.failOn == method {
		return errBoom
	}
	return nil
}

func (f *fakeStore) LockIssueStatusCatalog(_ context.Context, _ pgtype.UUID) error {
	if err := f.fail("LockIssueStatusCatalog"); err != nil {
		return err
	}
	f.locks++
	return nil
}

func (f *fakeStore) ListIssueStatusEntries(_ context.Context, _ db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error) {
	if err := f.fail("ListIssueStatusEntries"); err != nil {
		return nil, err
	}
	return append([]db.IssueStatus{}, f.statuses...), nil
}

func (f *fakeStore) CreateIssueStatusEntry(_ context.Context, arg db.CreateIssueStatusEntryParams) (db.IssueStatus, error) {
	if err := f.fail("CreateIssueStatusEntry"); err != nil {
		return db.IssueStatus{}, err
	}
	for _, row := range f.statuses {
		if row.Key == arg.Key || strings.EqualFold(row.Name, arg.Name) {
			return db.IssueStatus{}, errors.New("duplicate status")
		}
	}
	position := float64(0)
	for _, row := range f.statuses {
		if row.Category == arg.Category && row.Position >= position {
			position = row.Position + 1
		}
	}
	created := db.IssueStatus{
		ID:          newUUID(),
		WorkspaceID: arg.WorkspaceID,
		Key:         arg.Key,
		Name:        arg.Name,
		Description: arg.Description,
		Category:    arg.Category,
		Color:       arg.Color,
		Icon:        arg.Icon,
		Position:    position,
	}
	f.statuses = append(f.statuses, created)
	return created, nil
}

func (f *fakeStore) ListAllAgents(_ context.Context, _ pgtype.UUID) ([]db.Agent, error) {
	if err := f.fail("ListAllAgents"); err != nil {
		return nil, err
	}
	return append([]db.Agent{}, f.agents...), nil
}

func (f *fakeStore) CreateAgent(_ context.Context, arg db.CreateAgentParams) (db.Agent, error) {
	if err := f.fail("CreateAgent"); err != nil {
		return db.Agent{}, err
	}
	for _, row := range f.agents {
		if strings.EqualFold(row.Name, arg.Name) {
			return db.Agent{}, errors.New("duplicate agent name")
		}
	}
	created := db.Agent{
		ID:                 newUUID(),
		WorkspaceID:        arg.WorkspaceID,
		Name:               arg.Name,
		Description:        arg.Description,
		RuntimeMode:        arg.RuntimeMode,
		Instructions:       arg.Instructions,
		Visibility:         arg.Visibility,
		OwnerID:            arg.OwnerID,
		PermissionMode:     "private",
		MaxConcurrentTasks: arg.MaxConcurrentTasks,
	}
	f.agents = append(f.agents, created)
	return created, nil
}

func (f *fakeStore) ListIssueWorkflows(_ context.Context, _ pgtype.UUID) ([]db.IssueWorkflow, error) {
	if err := f.fail("ListIssueWorkflows"); err != nil {
		return nil, err
	}
	return append([]db.IssueWorkflow{}, f.workflows...), nil
}

func (f *fakeStore) CreateIssueWorkflow(_ context.Context, arg db.CreateIssueWorkflowParams) (db.IssueWorkflow, error) {
	if err := f.fail("CreateIssueWorkflow"); err != nil {
		return db.IssueWorkflow{}, err
	}
	for _, row := range f.workflows {
		if strings.EqualFold(row.Name, arg.Name) {
			return db.IssueWorkflow{}, errors.New("duplicate workflow name")
		}
	}
	created := db.IssueWorkflow{
		ID:               newUUID(),
		WorkspaceID:      arg.WorkspaceID,
		Name:             arg.Name,
		Description:      arg.Description,
		InitialStatusKey: arg.InitialStatusKey,
		Steps:            arg.Steps,
		OwnerID:          arg.OwnerID,
	}
	f.workflows = append(f.workflows, created)
	return created, nil
}

func (f *fakeStore) ListProjects(_ context.Context, _ db.ListProjectsParams) ([]db.Project, error) {
	if err := f.fail("ListProjects"); err != nil {
		return nil, err
	}
	return append([]db.Project{}, f.projects...), nil
}

func (f *fakeStore) CreateProject(_ context.Context, arg db.CreateProjectParams) (db.Project, error) {
	if err := f.fail("CreateProject"); err != nil {
		return db.Project{}, err
	}
	created := db.Project{
		ID:          newUUID(),
		WorkspaceID: arg.WorkspaceID,
		Title:       arg.Title,
		Status:      arg.Status,
		Priority:    arg.Priority,
		WorkflowID:  arg.WorkflowID,
	}
	f.projects = append(f.projects, created)
	return created, nil
}

func seed(t *testing.T, store *fakeStore) (pgtype.UUID, pgtype.UUID) {
	t.Helper()
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	return workspaceID, ownerID
}

// decodeSteps reads a workflow's stored columns back, so a test asserts what the
// workbench will read rather than what the encoder intended.
func decodeSteps(t *testing.T, raw []byte) []workflowStep {
	t.Helper()
	var steps []workflowStep
	if err := json.Unmarshal(raw, &steps); err != nil {
		t.Fatalf("decode steps: %v", err)
	}
	return steps
}

func TestEnsureSeedsEveryStationAndGate(t *testing.T) {
	store := &fakeStore{}
	seed(t, store)

	if store.locks != 1 {
		t.Fatalf("status catalog locked %d times, want 1", store.locks)
	}

	// Nine stations, nine gates, one terminal column.
	if len(store.statuses) != 19 {
		t.Fatalf("seeded %d statuses, want 19", len(store.statuses))
	}
	if len(store.agents) != 9 {
		t.Fatalf("seeded %d agents, want 9", len(store.agents))
	}
	if len(store.workflows) != 1 {
		t.Fatalf("seeded %d workflows, want 1", len(store.workflows))
	}
	if len(store.projects) != 1 {
		t.Fatalf("seeded %d projects, want 1", len(store.projects))
	}

	workflow := store.workflows[0]
	if workflow.InitialStatusKey != InitialStatusKey {
		t.Fatalf("initial status %q, want %q", workflow.InitialStatusKey, InitialStatusKey)
	}
	if store.projects[0].WorkflowID != workflow.ID {
		t.Fatal("project is not bound to the seeded workflow")
	}

	steps := decodeSteps(t, workflow.Steps)
	if len(steps) != 19 {
		t.Fatalf("workflow holds %d steps, want 19", len(steps))
	}

	// The workbench reads a person column as a gate only when an agent handles
	// the column after it. Every gate must therefore be followed by an agent.
	agentIDs := map[string]bool{}
	for _, agent := range store.agents {
		agentIDs[uuidText(agent.ID)] = true
	}
	for index, step := range steps {
		switch {
		case strings.HasPrefix(step.StatusKey, "station_"):
			if step.Handler.Type != handlerTypeAgent || !agentIDs[step.Handler.ID] {
				t.Fatalf("step %d (%s) is not handled by a seeded agent", index, step.StatusKey)
			}
		case strings.HasPrefix(step.StatusKey, "gate_"):
			if step.Handler.Type != handlerTypeMember {
				t.Fatalf("step %d (%s) is not a person gate", index, step.StatusKey)
			}
			if index+1 >= len(steps) || steps[index+1].Handler.Type == handlerTypeMember {
				t.Fatalf("gate %s is not followed by an agent column", step.StatusKey)
			}
		}
		if strings.TrimSpace(step.Instructions) == "" {
			t.Fatalf("step %s carries no instruction", step.StatusKey)
		}
	}

	// The columns run station, gate, station, gate, … and end on the released
	// column, which is what keeps the ninth gate a gate.
	for index := 0; index < 18; index += 2 {
		number := index/2 + 1
		if steps[index].StatusKey != stationKey(number) {
			t.Fatalf("column %d is %s, want %s", index, steps[index].StatusKey, stationKey(number))
		}
		if steps[index+1].StatusKey != gateKey(number) {
			t.Fatalf("column %d is %s, want %s", index+1, steps[index+1].StatusKey, gateKey(number))
		}
	}
	if last := steps[len(steps)-1]; last.StatusKey != ReleasedStatusKey {
		t.Fatalf("last column is %s, want %s", last.StatusKey, ReleasedStatusKey)
	}
}

func TestEnsureKeepsWhatTheWorkspaceAlreadyHas(t *testing.T) {
	store := &fakeStore{}
	workspaceID, ownerID := seed(t, store)

	// A second pass over the same workspace creates nothing.
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("second Ensure: %v", err)
	}
	if len(store.statuses) != 19 || len(store.agents) != 9 || len(store.workflows) != 1 || len(store.projects) != 1 {
		t.Fatalf("second pass changed the workspace: %d statuses, %d agents, %d workflows, %d projects",
			len(store.statuses), len(store.agents), len(store.workflows), len(store.projects))
	}
}

// The workspace already has its own status under a seeded name, under a
// different key. The catalog is unique on the name, so the station cannot be
// created and the workflow would point at a key the board does not have:
// seeding refuses the whole workspace and writes nothing, rather than leaving
// a workflow with a column that does not exist.
func TestEnsureRefusesAStatusNameTheWorkspaceAlreadyUses(t *testing.T) {
	own := db.IssueStatus{
		ID:          newUUID(),
		WorkspaceID: newUUID(),
		Key:         "own_dev",
		Name:        "开发",
		Category:    statusCategoryStarted,
		Color:       "#000000",
	}
	store := &fakeStore{statuses: []db.IssueStatus{own}}
	workspaceID := newUUID()

	err := Ensure(context.Background(), store, workspaceID, newUUID())
	if err == nil {
		t.Fatal("Ensure seeded a workflow whose station has no status of its own")
	}
	for _, want := range []string{pipeline.UUIDText(workspaceID), "开发", "station_7"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error %q does not name %q", err, want)
		}
	}
	if len(store.statuses) != 1 || len(store.agents) != 0 || len(store.workflows) != 0 || len(store.projects) != 0 {
		t.Fatalf("the refused pass wrote rows: %d statuses, %d agents, %d workflows, %d projects",
			len(store.statuses), len(store.agents), len(store.workflows), len(store.projects))
	}
	if store.statuses[0].Key != "own_dev" || store.statuses[0].Name != "开发" {
		t.Fatalf("member's status was changed: %+v", store.statuses[0])
	}
}

func TestEnsureKeepsAnExistingWorkflowUntouched(t *testing.T) {
	existing := db.IssueWorkflow{
		ID:               newUUID(),
		Name:             WorkflowName,
		InitialStatusKey: "backlog",
		Steps:            []byte(`[]`),
	}
	store := &fakeStore{workflows: []db.IssueWorkflow{existing}}
	seed(t, store)

	if len(store.workflows) != 1 {
		t.Fatalf("seeded a second workflow: %d", len(store.workflows))
	}
	if store.workflows[0].InitialStatusKey != "backlog" {
		t.Fatal("member's workflow was rewritten")
	}
}

func TestEnsureFailsOnAStoreError(t *testing.T) {
	methods := []string{
		"LockIssueStatusCatalog",
		"ListIssueStatusEntries",
		"CreateIssueStatusEntry",
		"ListAllAgents",
		"CreateAgent",
		"ListIssueWorkflows",
		"CreateIssueWorkflow",
		"ListProjects",
		"CreateProject",
	}
	for _, method := range methods {
		t.Run(method, func(t *testing.T) {
			store := &fakeStore{failOn: method}
			err := Ensure(context.Background(), store, newUUID(), newUUID())
			if !errors.Is(err, errBoom) {
				t.Fatalf("Ensure returned %v, want the store error", err)
			}
		})
	}
}

func TestStationNamesFitTheCatalog(t *testing.T) {
	// The status catalog caps a name at 64 characters and a description at 256,
	// and the agent roster caps a description at 255. A seed that overflows one
	// would fail on the first workspace it touched.
	for _, seed := range statusSeeds() {
		if len([]rune(seed.Name)) > 64 {
			t.Fatalf("status %q name is too long", seed.Key)
		}
		if len([]rune(seed.Description)) > 256 {
			t.Fatalf("status %q description is too long", seed.Key)
		}
	}
	for _, station := range stationSeeds {
		if len([]rune(truncateRunes(station.AgentBrief, agentDescriptionLimit))) > agentDescriptionLimit {
			t.Fatalf("agent %q description is too long", station.Agent)
		}
		if strings.TrimSpace(station.Work) == "" || strings.TrimSpace(station.GateCheck) == "" {
			t.Fatalf("station %d has an empty handoff", station.Number)
		}
	}
}
