package unifiedpipeline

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
// enforces the uniqueness rules seeding can trip over.
type fakeStore struct {
	statuses       []db.IssueStatus
	agents         []db.Agent
	squads         []db.Squad
	workflows      []db.IssueWorkflow
	projects       []db.Project
	issues         []migrationIssue
	issueWrites    int
	workflowWrites int
	locks          int
	failOn         string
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
	created := db.IssueStatus{
		ID:          newUUID(),
		WorkspaceID: arg.WorkspaceID,
		Key:         arg.Key,
		Name:        arg.Name,
		Description: arg.Description,
		Category:    arg.Category,
		Color:       arg.Color,
		Icon:        arg.Icon,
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

func (f *fakeStore) ListSquads(_ context.Context, _ pgtype.UUID) ([]db.Squad, error) {
	if err := f.fail("ListSquads"); err != nil {
		return nil, err
	}
	return append([]db.Squad{}, f.squads...), nil
}

func (f *fakeStore) CreateSquad(_ context.Context, _ db.CreateSquadParams) (db.Squad, error) {
	if err := f.fail("CreateSquad"); err != nil {
		return db.Squad{}, err
	}
	return db.Squad{}, errBoom
}

func (f *fakeStore) ListSquadMembers(_ context.Context, _ pgtype.UUID) ([]db.SquadMember, error) {
	if err := f.fail("ListSquadMembers"); err != nil {
		return nil, err
	}
	return nil, nil
}

func (f *fakeStore) AddSquadMember(_ context.Context, _ db.AddSquadMemberParams) (db.SquadMember, error) {
	if err := f.fail("AddSquadMember"); err != nil {
		return db.SquadMember{}, err
	}
	return db.SquadMember{}, errBoom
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

func (f *fakeStore) UpdateIssueWorkflow(_ context.Context, arg db.UpdateIssueWorkflowParams) (db.IssueWorkflow, error) {
	if err := f.fail("UpdateIssueWorkflow"); err != nil {
		return db.IssueWorkflow{}, err
	}
	for i := range f.workflows {
		if f.workflows[i].ID != arg.ID {
			continue
		}
		f.workflowWrites++
		f.workflows[i].Name = arg.Name
		f.workflows[i].Description = arg.Description
		f.workflows[i].InitialStatusKey = arg.InitialStatusKey
		f.workflows[i].Steps = arg.Steps
		return f.workflows[i], nil
	}
	return db.IssueWorkflow{}, errors.New("workflow not found")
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

// ListIssues filters by project the way the backfill reads a legacy project's
// issues. The page arguments are honoured so pagination bugs surface in tests.
func (f *fakeStore) ListIssues(_ context.Context, arg db.ListIssuesParams) ([]db.ListIssuesRow, error) {
	if err := f.fail("ListIssues"); err != nil {
		return nil, err
	}
	var matched []db.ListIssuesRow
	for _, issue := range f.issues {
		if issue.ProjectID != arg.ProjectID {
			continue
		}
		matched = append(matched, db.ListIssuesRow{
			ID:            issue.ID,
			WorkspaceID:   arg.WorkspaceID,
			Status:        issue.Status,
			ProjectID:     issue.ProjectID,
			ParentIssueID: issue.ParentIssueID,
		})
	}
	start := int(arg.Offset)
	if start > len(matched) {
		start = len(matched)
	}
	end := start + int(arg.Limit)
	if end > len(matched) {
		end = len(matched)
	}
	return matched[start:end], nil
}

// UpdateIssue applies only the fields the backfill sets and counts writes so a
// test can prove a second pass does not write anything.
func (f *fakeStore) UpdateIssue(_ context.Context, arg db.UpdateIssueParams) (db.Issue, error) {
	if err := f.fail("UpdateIssue"); err != nil {
		return db.Issue{}, err
	}
	f.issueWrites++
	for i := range f.issues {
		if f.issues[i].ID != arg.ID {
			continue
		}
		if arg.Status.Valid {
			f.issues[i].Status = arg.Status.String
		}
		if arg.ProjectID.Valid {
			f.issues[i].ProjectID = arg.ProjectID
		}
		return db.Issue{ID: arg.ID, Status: f.issues[i].Status, ProjectID: f.issues[i].ProjectID}, nil
	}
	return db.Issue{}, errors.New("issue not found")
}

func seed(t *testing.T, store *fakeStore) (pgtype.UUID, pgtype.UUID) {
	t.Helper()
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	return workspaceID, ownerID
}

func decodeSteps(t *testing.T, raw []byte) []workflowStep {
	t.Helper()
	var steps []workflowStep
	if err := json.Unmarshal(raw, &steps); err != nil {
		t.Fatalf("decode steps: %v", err)
	}
	return steps
}

// wantKeys is the locked final column sequence: the eight stages of the
// v1.1 collaboration proposal in flow order.
var wantKeys = []string{
	"backlog", "design_spec", "ready", "in_progress",
	"code_review", "biz_audit", "ready_to_release", "released",
}

func TestEnsureSeedsTheUnifiedFullChainWorkflow(t *testing.T) {
	store := &fakeStore{}
	seed(t, store)

	if store.locks != 1 {
		t.Fatalf("status catalog locked %d times, want 1", store.locks)
	}
	if len(store.statuses) != len(wantKeys) {
		t.Fatalf("seeded %d statuses, want %d", len(store.statuses), len(wantKeys))
	}
	if len(store.agents) != 6 {
		t.Fatalf("seeded %d agents, want 6", len(store.agents))
	}
	if len(store.workflows) != 1 {
		t.Fatalf("seeded %d workflows, want 1", len(store.workflows))
	}
	if len(store.projects) != 1 {
		t.Fatalf("seeded %d projects, want 1", len(store.projects))
	}

	workflow := store.workflows[0]
	if workflow.Name != WorkflowName {
		t.Fatalf("workflow name %q, want %q", workflow.Name, WorkflowName)
	}
	if workflow.InitialStatusKey != InitialStatusKey {
		t.Fatalf("initial status %q, want %q", workflow.InitialStatusKey, InitialStatusKey)
	}
	if store.projects[0].Title != ProjectTitle {
		t.Fatalf("project title %q, want %q", store.projects[0].Title, ProjectTitle)
	}
	if store.projects[0].WorkflowID != workflow.ID {
		t.Fatal("project is not bound to the seeded workflow")
	}

	steps := decodeSteps(t, workflow.Steps)
	if len(steps) != len(wantKeys) {
		t.Fatalf("workflow holds %d steps, want %d", len(steps), len(wantKeys))
	}

	agentIDs := map[string]bool{}
	agentNames := map[string]bool{}
	for _, agent := range store.agents {
		agentIDs[uuidText(agent.ID)] = true
		agentNames[agent.Name] = true
	}
	for _, want := range []string{"TechLead", "Engineer", "CodeReviewer", "Integrator", "QA", "UED"} {
		if !agentNames[want] {
			t.Fatalf("agent %q was not seeded", want)
		}
	}
	for index, want := range wantKeys {
		step := steps[index]
		if step.StatusKey != want {
			t.Fatalf("column %d is %s, want %s", index, step.StatusKey, want)
		}
		if strings.TrimSpace(step.Instructions) == "" {
			t.Fatalf("step %s carries no instruction", step.StatusKey)
		}
		switch want {
		case "backlog":
			if step.Handler.Type != handlerTypeNone {
				t.Fatalf("step %d (%s) is not a parking column", index, step.StatusKey)
			}
			for _, term := range []string{"L0", "L1"} {
				if !strings.Contains(step.Instructions, term) {
					t.Fatalf("backlog instructions must describe %s split: %q", term, step.Instructions)
				}
			}
		case "design_spec":
			for _, term := range []string{"L1", "PRD", "UED"} {
				if !strings.Contains(step.Instructions, term) {
					t.Fatalf("design/spec instructions must describe per-L1 PRD/UED: %q", step.Instructions)
				}
			}
		case "biz_audit":
			if step.Handler.Type != handlerTypeMember {
				t.Fatalf("step %d (%s) is not a person gate", index, step.StatusKey)
			}
		default:
			if step.Handler.Type != handlerTypeAgent || !agentIDs[step.Handler.ID] {
				t.Fatalf("step %d (%s) is not handled by a seeded agent", index, step.StatusKey)
			}
		}
	}
}

// pipeline.Validate is reached through Ensure: a declaration that would be
// rejected is refused before any store write. This test keeps the archive
// block's human gate honest — a trailing person column would fail Validate, so
// the block must end on an agent column.
func TestDeclarationPassesPipelineValidation(t *testing.T) {
	if err := pipeline.Validate(declaration()); err != nil {
		t.Fatalf("declaration is not seedable: %v", err)
	}
}

func TestEnsureKeepsWhatTheWorkspaceAlreadyHas(t *testing.T) {
	store := &fakeStore{}
	workspaceID, ownerID := seed(t, store)

	// A second pass over the same workspace creates nothing and overwrites no
	// row: a member's later edit to a column, agent, workflow or project stays.
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("second Ensure: %v", err)
	}
	if len(store.statuses) != len(wantKeys) || len(store.agents) != 6 || len(store.workflows) != 1 || len(store.projects) != 1 {
		t.Fatalf("second pass changed the workspace: %d statuses, %d agents, %d workflows, %d projects",
			len(store.statuses), len(store.agents), len(store.workflows), len(store.projects))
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

func TestEnsureRefusesAStatusNameTheWorkspaceAlreadyUses(t *testing.T) {
	own := db.IssueStatus{
		ID:          newUUID(),
		WorkspaceID: newUUID(),
		Key:         "own_ready",
		Name:        "Ready",
		Category:    statusCategoryStarted,
		Color:       "#000000",
	}
	store := &fakeStore{statuses: []db.IssueStatus{own}}
	workspaceID := newUUID()

	err := Ensure(context.Background(), store, workspaceID, newUUID())
	if err == nil {
		t.Fatal("Ensure seeded a workflow whose station has no status of its own")
	}
	for _, want := range []string{pipeline.UUIDText(workspaceID), "Ready", "ready"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error %q does not name %q", err, want)
		}
	}
	if len(store.statuses) != 1 || len(store.agents) != 0 || len(store.workflows) != 0 || len(store.projects) != 0 {
		t.Fatalf("the refused pass wrote rows: %d statuses, %d agents, %d workflows, %d projects",
			len(store.statuses), len(store.agents), len(store.workflows), len(store.projects))
	}
	if store.statuses[0].Key != "own_ready" || store.statuses[0].Name != "Ready" {
		t.Fatalf("member's status was changed: %+v", store.statuses[0])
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

func TestUpgradeRewritesAnExistingUnifiedWorkflowToEightStages(t *testing.T) {
	workspaceID, ownerID := newUUID(), newUUID()
	oldSteps, err := json.Marshal([]workflowStep{
		{StatusKey: "station_1", Handler: pipeline.StoredHandler{Type: handlerTypeAgent, ID: uuidText(newUUID())}, Instructions: "旧调研"},
		{StatusKey: "gate_1", Handler: pipeline.StoredHandler{Type: handlerTypeMember, ID: uuidText(ownerID)}, Instructions: "旧门禁"},
	})
	if err != nil {
		t.Fatalf("marshal old steps: %v", err)
	}
	existing := db.IssueWorkflow{
		ID:               newUUID(),
		WorkspaceID:      workspaceID,
		Name:             WorkflowName,
		Description:      "old description",
		InitialStatusKey: "station_1",
		Steps:            oldSteps,
	}
	store := &fakeStore{
		workflows: []db.IssueWorkflow{existing},
		statuses: []db.IssueStatus{
			{ID: newUUID(), WorkspaceID: workspaceID, Key: "station_1", Name: "需求调研"},
			{ID: newUUID(), WorkspaceID: workspaceID, Key: "gate_1", Name: "G1 材料确认"},
		},
	}

	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Upgrade: %v", err)
	}
	if len(store.workflows) != 1 || store.workflows[0].ID != existing.ID {
		t.Fatalf("workflow id changed or duplicated: %+v", store.workflows)
	}
	upgraded := store.workflows[0]
	if upgraded.InitialStatusKey != InitialStatusKey {
		t.Fatalf("initial status = %q, want %q", upgraded.InitialStatusKey, InitialStatusKey)
	}
	steps := decodeSteps(t, upgraded.Steps)
	if len(steps) != len(wantKeys) {
		t.Fatalf("upgraded workflow holds %d steps, want %d", len(steps), len(wantKeys))
	}
	for i, want := range wantKeys {
		if steps[i].StatusKey != want {
			t.Fatalf("upgraded step %d = %s, want %s", i, steps[i].StatusKey, want)
		}
	}
	foundReviewGate := false
	for _, row := range store.statuses {
		if row.Key == BizAuditStatusKey && row.Name == "Biz Audit" {
			foundReviewGate = true
		}
	}
	if !foundReviewGate {
		t.Fatal("upgrade did not seed the Biz Audit status")
	}
	writes := store.workflowWrites
	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("second Upgrade: %v", err)
	}
	if store.workflowWrites != writes {
		t.Fatalf("second Upgrade rewrote the workflow again: %d -> %d", writes, store.workflowWrites)
	}
}

func TestStationNamesFitTheCatalog(t *testing.T) {
	// The status catalog caps a name at 64 characters and a description at 256,
	// and the agent roster caps a description at 255. A seed that overflows one
	// would fail on the first workspace it touched.
	for _, column := range declaration().Columns {
		if len([]rune(column.Name)) > pipeline.MaxNameRunes {
			t.Fatalf("status %q name is too long", column.Key)
		}
		if len([]rune(column.Description)) > pipeline.MaxDescriptionRunes {
			t.Fatalf("status %q description is too long", column.Key)
		}
		if len([]rune(column.Instructions)) > pipeline.MaxInstructionsRunes {
			t.Fatalf("status %q instructions are too long", column.Key)
		}
	}
	for _, stage := range stageSeeds {
		if stage.Human || stage.Agent == "" {
			continue
		}
		if len([]rune(stage.Brief)) > 255 {
			t.Fatalf("agent %q description is too long", stage.Agent)
		}
	}
	for _, agent := range extraAgentSeeds {
		if len([]rune(agent.Brief)) > 255 {
			t.Fatalf("agent %q description is too long", agent.Name)
		}
		if len([]rune(agent.Instructions)) > pipeline.MaxInstructionsRunes {
			t.Fatalf("agent %q instructions are too long", agent.Name)
		}
	}
}
