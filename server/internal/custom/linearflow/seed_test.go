package linearflow

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func newUUID() pgtype.UUID {
	return pgtype.UUID{Bytes: uuid.New(), Valid: true}
}

// fakeStore is an in-memory stand-in for the generated query set: it keeps
// the rows Ensure reads and writes and enforces the uniqueness rules seeding
// can trip over.
type fakeStore struct {
	statuses  []db.IssueStatus
	agents    []db.Agent
	squads    []db.Squad
	workflows []db.IssueWorkflow
	projects  []db.Project
}

func (f *fakeStore) LockIssueStatusCatalog(context.Context, pgtype.UUID) error { return nil }

func (f *fakeStore) ListIssueStatusEntries(context.Context, db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error) {
	return append([]db.IssueStatus{}, f.statuses...), nil
}

func (f *fakeStore) CreateIssueStatusEntry(_ context.Context, arg db.CreateIssueStatusEntryParams) (db.IssueStatus, error) {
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

func (f *fakeStore) ListAllAgents(context.Context, pgtype.UUID) ([]db.Agent, error) {
	return append([]db.Agent{}, f.agents...), nil
}

func (f *fakeStore) CreateAgent(_ context.Context, arg db.CreateAgentParams) (db.Agent, error) {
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

func (f *fakeStore) ListSquads(context.Context, pgtype.UUID) ([]db.Squad, error) {
	return append([]db.Squad{}, f.squads...), nil
}

func (f *fakeStore) CreateSquad(context.Context, db.CreateSquadParams) (db.Squad, error) {
	return db.Squad{}, errors.New("this pipeline staffs no squads")
}

func (f *fakeStore) ListSquadMembers(context.Context, pgtype.UUID) ([]db.SquadMember, error) {
	return nil, nil
}

func (f *fakeStore) AddSquadMember(context.Context, db.AddSquadMemberParams) (db.SquadMember, error) {
	return db.SquadMember{}, errors.New("this pipeline staffs no squads")
}

func (f *fakeStore) ListIssueWorkflows(context.Context, pgtype.UUID) ([]db.IssueWorkflow, error) {
	return append([]db.IssueWorkflow{}, f.workflows...), nil
}

func (f *fakeStore) CreateIssueWorkflow(_ context.Context, arg db.CreateIssueWorkflowParams) (db.IssueWorkflow, error) {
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

func (f *fakeStore) ListProjects(context.Context, db.ListProjectsParams) ([]db.Project, error) {
	return append([]db.Project{}, f.projects...), nil
}

func (f *fakeStore) CreateProject(_ context.Context, arg db.CreateProjectParams) (db.Project, error) {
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

func TestDeclarationIsValidAndLinear(t *testing.T) {
	decl := declaration()
	if err := pipeline.Validate(decl); err != nil {
		t.Fatalf("declaration does not validate: %v", err)
	}
	if decl.WorkflowName != WorkflowName || decl.ProjectTitle != ProjectTitle {
		t.Fatalf("declaration names = %q / %q", decl.WorkflowName, decl.ProjectTitle)
	}
	wantKeys := []string{
		InitialStatusKey, DesignStatusKey, DesignReviewStatusKey, DevStatusKey,
		SelfReviewStatusKey, TestStatusKey, ReviewStatusKey, MergeStatusKey,
		BlockedStatusKey, DoneStatusKey, CancelledStatusKey,
	}
	if len(decl.Columns) != len(wantKeys) {
		t.Fatalf("got %d columns, want %d", len(decl.Columns), len(wantKeys))
	}
	for i, key := range wantKeys {
		if decl.Columns[i].Key != key {
			t.Errorf("column %d key = %q, want %q", i, decl.Columns[i].Key, key)
		}
	}
	byKey := map[string]pipeline.Column{}
	for _, column := range decl.Columns {
		byKey[column.Key] = column
	}
	if got := byKey[InitialStatusKey].Executor.Kind; got != pipeline.ExecutorNone {
		t.Errorf("待办 executor = %q, want none", got)
	}
	for _, key := range []string{DesignReviewStatusKey, ReviewStatusKey, BlockedStatusKey} {
		if got := byKey[key].Executor.Kind; got != pipeline.ExecutorMember {
			t.Errorf("%s executor = %q, want member", key, got)
		}
	}
	if !byKey[BlockedStatusKey].MemberExit {
		t.Errorf("%s should be a member exit", BlockedStatusKey)
	}
	for _, key := range []string{DesignStatusKey, DevStatusKey, SelfReviewStatusKey, TestStatusKey, MergeStatusKey} {
		column := byKey[key]
		if column.Executor.Kind != pipeline.ExecutorAgent {
			t.Errorf("%s executor = %q, want agent", key, column.Executor.Kind)
		}
		if !column.ConfirmBeforeAdvance {
			t.Errorf("%s should wait for confirmation", key)
		}
	}
	for _, key := range []string{DesignStatusKey, TestStatusKey, ReviewStatusKey} {
		if !byKey[key].Skippable {
			t.Errorf("%s should be skippable", key)
		}
	}
	for _, key := range []string{InitialStatusKey, DevStatusKey, SelfReviewStatusKey, MergeStatusKey, BlockedStatusKey, DoneStatusKey, CancelledStatusKey} {
		if byKey[key].Skippable {
			t.Errorf("%s should not be skippable", key)
		}
	}
	if byKey[DesignStatusKey].NextStatusKey != DesignReviewStatusKey || byKey[DesignStatusKey].BackStatusKey != "" {
		t.Errorf("方案设计 routes = next %q back %q", byKey[DesignStatusKey].NextStatusKey, byKey[DesignStatusKey].BackStatusKey)
	}
	if byKey[DesignReviewStatusKey].NextStatusKey != DevStatusKey || byKey[DesignReviewStatusKey].BackStatusKey != DesignStatusKey {
		t.Errorf("方案确认 routes = next %q back %q", byKey[DesignReviewStatusKey].NextStatusKey, byKey[DesignReviewStatusKey].BackStatusKey)
	}
	if byKey[DevStatusKey].NextStatusKey != SelfReviewStatusKey || byKey[DevStatusKey].BackStatusKey != DesignStatusKey {
		t.Errorf("开发中 routes = next %q back %q", byKey[DevStatusKey].NextStatusKey, byKey[DevStatusKey].BackStatusKey)
	}
	if byKey[SelfReviewStatusKey].NextStatusKey != TestStatusKey || byKey[SelfReviewStatusKey].BackStatusKey != DevStatusKey {
		t.Errorf("AI 代码自审 routes = next %q back %q", byKey[SelfReviewStatusKey].NextStatusKey, byKey[SelfReviewStatusKey].BackStatusKey)
	}
	if byKey[TestStatusKey].NextStatusKey != ReviewStatusKey || byKey[TestStatusKey].BackStatusKey != DevStatusKey {
		t.Errorf("业务验证 routes = next %q back %q", byKey[TestStatusKey].NextStatusKey, byKey[TestStatusKey].BackStatusKey)
	}
	if byKey[MergeStatusKey].NextStatusKey != DoneStatusKey || byKey[MergeStatusKey].BackStatusKey != ReviewStatusKey {
		t.Errorf("待合并/批量发版 routes = next %q back %q", byKey[MergeStatusKey].NextStatusKey, byKey[MergeStatusKey].BackStatusKey)
	}
	if byKey[BlockedStatusKey].NextStatusKey != DevStatusKey || byKey[BlockedStatusKey].BackStatusKey != DesignStatusKey {
		t.Errorf("阻塞/需介入 routes = next %q back %q", byKey[BlockedStatusKey].NextStatusKey, byKey[BlockedStatusKey].BackStatusKey)
	}
}

func TestEnsureSeedsLinearPipelineAndIsIdempotent(t *testing.T) {
	store := &fakeStore{}
	// The unified pipeline shares key stage_4 (业务测试); a workspace carrying
	// both must reuse that active status instead of failing on the name.
	store.statuses = append(store.statuses, db.IssueStatus{
		ID: newUUID(), Key: TestStatusKey, Name: "业务测试", Category: categoryStarted,
	})
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if len(store.workflows) != 1 {
		t.Fatalf("got %d workflows, want 1", len(store.workflows))
	}
	workflow := store.workflows[0]
	if workflow.Name != WorkflowName || workflow.InitialStatusKey != InitialStatusKey {
		t.Fatalf("workflow = %+v", workflow)
	}
	if len(store.projects) != 1 || store.projects[0].WorkflowID != workflow.ID || store.projects[0].Title != ProjectTitle {
		t.Fatalf("project = %+v", store.projects)
	}
	if len(store.agents) != 5 {
		t.Fatalf("got %d agents, want 5", len(store.agents))
	}
	steps, err := issueworkflow.DecodeSteps(workflow.Steps)
	if err != nil {
		t.Fatalf("seeded steps do not decode in the workflow engine: %v", err)
	}
	if len(steps) != len(stageColumns) {
		t.Fatalf("got %d steps, want %d", len(steps), len(stageColumns))
	}
	byKey := map[string]issueworkflow.Step{}
	for _, step := range steps {
		byKey[step.StatusKey] = step
	}
	design := byKey[DesignStatusKey]
	if design.Handler.Type != issueworkflow.HandlerAgent || design.Handler.ID == "" {
		t.Errorf("方案设计 handler = %+v", design.Handler)
	}
	if !design.ConfirmBeforeAdvance || !design.Skippable || design.NextStatusKey != DesignReviewStatusKey {
		t.Errorf("方案设计 step = %+v", design)
	}
	if got := byKey[DesignReviewStatusKey].Handler; got.Type != issueworkflow.HandlerMember || got.ID != pipeline.UUIDText(ownerID) {
		t.Errorf("方案确认 handler = %+v, want member %s", got, pipeline.UUIDText(ownerID))
	}
	if got := byKey[ReviewStatusKey].Handler; got.Type != issueworkflow.HandlerMember || got.ID != pipeline.UUIDText(ownerID) {
		t.Errorf("人工验收 handler = %+v, want member %s", got, pipeline.UUIDText(ownerID))
	}
	if got := byKey[BlockedStatusKey].Handler; got.Type != issueworkflow.HandlerMember || got.ID != pipeline.UUIDText(ownerID) {
		t.Errorf("阻塞/需介入 handler = %+v, want member %s", got, pipeline.UUIDText(ownerID))
	}
	if got := byKey[InitialStatusKey].Handler; got.Type != issueworkflow.HandlerNone {
		t.Errorf("待办 handler = %+v, want none", got)
	}
	// Agent prompts carry the hard constraint to hold the issue at its status.
	for _, agent := range store.agents {
		if !strings.Contains(agent.Instructions, "不要自行推进到下一环节") {
			t.Errorf("agent %q instructions do not hold the stage: %q", agent.Name, agent.Instructions)
		}
	}
	var raw []pipeline.StoredStep
	if err := json.Unmarshal(workflow.Steps, &raw); err != nil {
		t.Fatalf("decode raw steps: %v", err)
	}

	// A second run writes nothing new.
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("second Ensure: %v", err)
	}
	if len(store.workflows) != 1 || len(store.projects) != 1 || len(store.agents) != 5 || len(store.statuses) != 11 {
		t.Fatalf("second Ensure wrote rows: statuses=%d agents=%d workflows=%d projects=%d",
			len(store.statuses), len(store.agents), len(store.workflows), len(store.projects))
	}
}
