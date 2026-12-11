package devpipeline

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	"github.com/multica-ai/multica/server/internal/custom/stationflow"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var errBoom = errors.New("boom")

func newUUID() pgtype.UUID {
	return pgtype.UUID{Bytes: uuid.New(), Valid: true}
}

// fakeStore is an in-memory stand-in for the generated query set: it keeps the
// rows Ensure reads and writes, mints ids the way the database does, and
// enforces the uniqueness rules seeding can trip over — a status is unique on
// key and on lower(name) within a workspace, and so are an agent's, a squad's
// and a workflow's name, and a squad member on (squad, type, id).
//
// It satisfies both pipeline.Store and stationflow.Store, which is what lets a
// test seed two different pipelines into one workspace.
type fakeStore struct {
	statuses     []db.IssueStatus
	agents       []db.Agent
	squads       []db.Squad
	squadMembers []db.SquadMember
	workflows    []db.IssueWorkflow
	projects     []db.Project
	locks        int
	failOn       string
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
	permissionMode, _ := arg.PermissionMode.(string)
	created := db.Agent{
		ID:                 newUUID(),
		WorkspaceID:        arg.WorkspaceID,
		Name:               arg.Name,
		Description:        arg.Description,
		RuntimeMode:        arg.RuntimeMode,
		Instructions:       arg.Instructions,
		Visibility:         arg.Visibility,
		OwnerID:            arg.OwnerID,
		PermissionMode:     permissionMode,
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

func (f *fakeStore) CreateSquad(_ context.Context, arg db.CreateSquadParams) (db.Squad, error) {
	if err := f.fail("CreateSquad"); err != nil {
		return db.Squad{}, err
	}
	for _, row := range f.squads {
		if strings.EqualFold(row.Name, arg.Name) {
			return db.Squad{}, errors.New("duplicate squad name")
		}
	}
	created := db.Squad{
		ID:          newUUID(),
		WorkspaceID: arg.WorkspaceID,
		Name:        arg.Name,
		Description: arg.Description,
		LeaderID:    arg.LeaderID,
		CreatorID:   arg.CreatorID,
		AvatarUrl:   arg.AvatarUrl,
	}
	f.squads = append(f.squads, created)
	return created, nil
}

func (f *fakeStore) ListSquadMembers(_ context.Context, squadID pgtype.UUID) ([]db.SquadMember, error) {
	if err := f.fail("ListSquadMembers"); err != nil {
		return nil, err
	}
	members := []db.SquadMember{}
	for _, row := range f.squadMembers {
		if row.SquadID == squadID {
			members = append(members, row)
		}
	}
	return members, nil
}

func (f *fakeStore) AddSquadMember(_ context.Context, arg db.AddSquadMemberParams) (db.SquadMember, error) {
	if err := f.fail("AddSquadMember"); err != nil {
		return db.SquadMember{}, err
	}
	for _, row := range f.squadMembers {
		if row.SquadID == arg.SquadID && row.MemberType == arg.MemberType && row.MemberID == arg.MemberID {
			return db.SquadMember{}, errors.New("duplicate squad member")
		}
	}
	created := db.SquadMember{
		ID:         newUUID(),
		SquadID:    arg.SquadID,
		MemberType: arg.MemberType,
		MemberID:   arg.MemberID,
		Role:       arg.Role,
	}
	f.squadMembers = append(f.squadMembers, created)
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

func agentIDByName(t *testing.T, store *fakeStore, name string) string {
	t.Helper()
	for _, row := range store.agents {
		if row.Name == name {
			return uuidText(row.ID)
		}
	}
	t.Fatalf("no agent named %q was seeded", name)
	return ""
}

func squadIDByName(t *testing.T, store *fakeStore, name string) string {
	t.Helper()
	for _, row := range store.squads {
		if row.Name == name {
			return uuidText(row.ID)
		}
	}
	t.Fatalf("no squad named %q was seeded", name)
	return ""
}

// TestDeclarationDeclaresTheFiveStagesAndTheirGates pins the pipeline as data:
// the nine columns in flow order, who handles each one, and the rework routes
// out of the gates. It is the declaration the workbench and the agents read, so
// a change here is a change to the pipeline itself.
func TestDeclarationDeclaresTheFiveStagesAndTheirGates(t *testing.T) {
	decl := declaration()

	if decl.WorkflowName != "AI 研发流水线" || decl.ProjectTitle != "AI 研发流水线" {
		t.Fatalf("workflow %q / project %q, want AI 研发流水线 for both", decl.WorkflowName, decl.ProjectTitle)
	}
	if decl.InitialStatusKey != "dev_baseline" {
		t.Fatalf("initial column is %q, want dev_baseline", decl.InitialStatusKey)
	}

	want := []struct {
		key      string
		name     string
		category string
		color    string
		kind     string
		who      string
		back     string
	}{
		{key: "dev_baseline", name: "确认基线", category: "started", color: "#6b7280", kind: "member"},
		{key: "dev_build", name: "AI 设计开发", category: "started", color: "#2563eb", kind: "squad", who: "研发交付小队"},
		{key: "dev_gate_design", name: "设计审查", category: "started", color: "#6b7280", kind: "member", back: "dev_build"},
		{key: "dev_verify", name: "独立验证", category: "started", color: "#2563eb", kind: "squad", who: "质量保障小队"},
		{key: "dev_gate_evidence", name: "证据门禁", category: "started", color: "#6b7280", kind: "member", back: "dev_verify"},
		{key: "dev_candidate", name: "候选构建与隔离回归", category: "started", color: "#2563eb", kind: "squad", who: "质量保障小队"},
		{key: "dev_acceptance", name: "人类业务验收", category: "started", color: "#6b7280", kind: "member", back: "dev_build"},
		{key: "dev_release", name: "发布与反馈", category: "started", color: "#2563eb", kind: "agent", who: "发布 Agent"},
		{key: "dev_released", name: "研发已发布", category: "done", color: "#16a34a", kind: "agent", who: "发布 Agent"},
	}

	if len(decl.Columns) != len(want) {
		t.Fatalf("declaration holds %d columns, want %d", len(decl.Columns), len(want))
	}
	for index, expected := range want {
		column := decl.Columns[index]
		if column.Key != expected.key || column.Name != expected.name {
			t.Fatalf("column %d is %q / %q, want %q / %q", index, column.Key, column.Name, expected.key, expected.name)
		}
		if column.Category != expected.category || column.Color != expected.color {
			t.Fatalf("column %q is %q / %q, want %q / %q",
				column.Key, column.Category, column.Color, expected.category, expected.color)
		}
		if column.Executor.Kind != expected.kind {
			t.Fatalf("column %q is handled by a %q, want a %q", column.Key, column.Executor.Kind, expected.kind)
		}
		switch expected.kind {
		case "squad":
			if column.Executor.Squad.Name != expected.who {
				t.Fatalf("column %q is handed to squad %q, want %q", column.Key, column.Executor.Squad.Name, expected.who)
			}
		case "agent":
			if column.Executor.Agent.Name != expected.who {
				t.Fatalf("column %q is handed to agent %q, want %q", column.Key, column.Executor.Agent.Name, expected.who)
			}
		}
		if column.BackStatusKey != expected.back {
			t.Fatalf("column %q falls back to %q, want %q", column.Key, column.BackStatusKey, expected.back)
		}
		if column.NextStatusKey != "" {
			t.Fatalf("column %q pins a next column %q; the board order decides", column.Key, column.NextStatusKey)
		}
		if strings.TrimSpace(column.Instructions) == "" {
			t.Fatalf("column %q carries no instruction", column.Key)
		}
		if strings.TrimSpace(column.Description) == "" {
			t.Fatalf("column %q carries no description", column.Key)
		}
	}
}

// TestDeclarationStaffsTwoSquads checks the two delivery squads and the agents
// behind them: a squad hands a column to several agents, so the roster, the
// leader and the membership all have to be right for the column to run.
func TestDeclarationStaffsTwoSquads(t *testing.T) {
	decl := declaration()

	want := []struct {
		squad   string
		leader  string
		members []string
	}{
		{squad: "研发交付小队", leader: "研发编排 Leader", members: []string{"研发编排 Leader", "研发架构 Architect", "研发实现 Developer"}},
		{squad: "质量保障小队", leader: "质量审查 Reviewer", members: []string{"质量审查 Reviewer", "质量验证 QA"}},
	}

	var declared []struct {
		squad   string
		leader  string
		members []string
	}
	seen := map[string]bool{}
	for _, column := range decl.Columns {
		if column.Executor.Kind != "squad" || seen[column.Executor.Squad.Name] {
			continue
		}
		squad := column.Executor.Squad
		seen[squad.Name] = true
		entry := struct {
			squad   string
			leader  string
			members []string
		}{squad: squad.Name, leader: squad.Leader}
		for _, member := range squad.Members {
			entry.members = append(entry.members, member.Name)
			if strings.TrimSpace(member.Instructions) == "" {
				t.Fatalf("agent %q carries no instructions", member.Name)
			}
		}
		declared = append(declared, entry)
	}

	if len(declared) != len(want) {
		t.Fatalf("declaration staffs %d squads, want %d", len(declared), len(want))
	}
	for index, expected := range want {
		if declared[index].squad != expected.squad || declared[index].leader != expected.leader {
			t.Fatalf("squad %d is %q led by %q, want %q led by %q",
				index, declared[index].squad, declared[index].leader, expected.squad, expected.leader)
		}
		if strings.Join(declared[index].members, "|") != strings.Join(expected.members, "|") {
			t.Fatalf("squad %q staffs %v, want %v", expected.squad, declared[index].members, expected.members)
		}
	}
}

func seed(t *testing.T, store *fakeStore) (pgtype.UUID, pgtype.UUID) {
	t.Helper()
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	return workspaceID, ownerID
}

// TestEnsureSeedsTheWorkflowTheWorkbenchReads asserts on the stored rows rather
// than on the declaration: the steps, their handlers and the project binding
// are what the workbench and the workflow engine actually read.
func TestEnsureSeedsTheWorkflowTheWorkbenchReads(t *testing.T) {
	store := &fakeStore{}
	workspaceID, ownerID := seed(t, store)

	if store.locks != 1 {
		t.Fatalf("status catalog locked %d times, want 1", store.locks)
	}
	if len(store.statuses) != 9 {
		t.Fatalf("seeded %d statuses, want 9", len(store.statuses))
	}
	if len(store.agents) != 6 {
		t.Fatalf("seeded %d agents, want 6", len(store.agents))
	}
	if len(store.squads) != 2 {
		t.Fatalf("seeded %d squads, want 2", len(store.squads))
	}
	if len(store.squadMembers) != 5 {
		t.Fatalf("seeded %d squad members, want 5", len(store.squadMembers))
	}
	if len(store.workflows) != 1 || len(store.projects) != 1 {
		t.Fatalf("seeded %d workflows and %d projects, want 1 and 1", len(store.workflows), len(store.projects))
	}

	workflow := store.workflows[0]
	if workflow.Name != WorkflowName || workflow.InitialStatusKey != InitialStatusKey {
		t.Fatalf("workflow is %q entering at %q, want %q entering at %q",
			workflow.Name, workflow.InitialStatusKey, WorkflowName, InitialStatusKey)
	}
	if store.projects[0].WorkflowID != workflow.ID {
		t.Fatal("project is not bound to the seeded workflow")
	}

	for _, row := range store.agents {
		if row.OwnerID != ownerID || row.WorkspaceID != workspaceID {
			t.Fatalf("agent %q was seeded outside the workspace or without its owner", row.Name)
		}
	}

	steps := decodeSteps(t, workflow.Steps)
	if len(steps) != 9 {
		t.Fatalf("workflow holds %d steps, want 9", len(steps))
	}
	for index, want := range []struct {
		key  string
		kind string
		id   string
	}{
		{key: "dev_baseline", kind: "member", id: uuidText(ownerID)},
		{key: "dev_build", kind: "squad", id: squadIDByName(t, store, "研发交付小队")},
		{key: "dev_gate_design", kind: "member", id: uuidText(ownerID)},
		{key: "dev_verify", kind: "squad", id: squadIDByName(t, store, "质量保障小队")},
		{key: "dev_gate_evidence", kind: "member", id: uuidText(ownerID)},
		{key: "dev_candidate", kind: "squad", id: squadIDByName(t, store, "质量保障小队")},
		{key: "dev_acceptance", kind: "member", id: uuidText(ownerID)},
		{key: "dev_release", kind: "agent", id: agentIDByName(t, store, "发布 Agent")},
		{key: "dev_released", kind: "agent", id: agentIDByName(t, store, "发布 Agent")},
	} {
		step := steps[index]
		if step.StatusKey != want.key {
			t.Fatalf("column %d is %s, want %s", index, step.StatusKey, want.key)
		}
		if step.Handler.Type != want.kind || step.Handler.ID != want.id {
			t.Fatalf("column %s is handled by %s %s, want %s %s",
				step.StatusKey, step.Handler.Type, step.Handler.ID, want.kind, want.id)
		}
		if strings.TrimSpace(step.Instructions) == "" {
			t.Fatalf("step %s carries no instruction", step.StatusKey)
		}
		if step.NextStatusKey != "" {
			t.Fatalf("step %s pins next column %q; the board order decides", step.StatusKey, step.NextStatusKey)
		}
	}

	// The three rework routes a gate can send an issue back on.
	back := map[string]string{}
	for _, step := range steps {
		back[step.StatusKey] = step.BackStatusKey
	}
	for key, want := range map[string]string{
		"dev_gate_design":   "dev_build",
		"dev_gate_evidence": "dev_verify",
		"dev_acceptance":    "dev_build",
	} {
		if back[key] != want {
			t.Fatalf("column %s falls back to %q, want %q", key, back[key], want)
		}
	}
	for _, key := range []string{"dev_baseline", "dev_build", "dev_verify", "dev_candidate", "dev_release", "dev_released"} {
		if back[key] != "" {
			t.Fatalf("column %s stores a fallback %q it should not have", key, back[key])
		}
	}
}

// TestEnsureSeedsEachSquadWithItsLeaderAndMembers checks the roster rows a
// squad column hands work to: the squad exists, its leader is the leader agent,
// and every member is in it.
func TestEnsureSeedsEachSquadWithItsLeaderAndMembers(t *testing.T) {
	store := &fakeStore{}
	seed(t, store)

	want := map[string]struct {
		leader  string
		members []string
	}{
		"研发交付小队": {leader: "研发编排 Leader", members: []string{"研发编排 Leader", "研发架构 Architect", "研发实现 Developer"}},
		"质量保障小队": {leader: "质量审查 Reviewer", members: []string{"质量审查 Reviewer", "质量验证 QA"}},
	}

	for name, expected := range want {
		var squad db.Squad
		for _, row := range store.squads {
			if row.Name == name {
				squad = row
			}
		}
		if squad.ID == (pgtype.UUID{}) {
			t.Fatalf("no squad named %q was seeded", name)
		}
		if got := uuidText(squad.LeaderID); got != agentIDByName(t, store, expected.leader) {
			t.Fatalf("squad %q is led by %s, want the %q agent", name, got, expected.leader)
		}

		roles := map[string]string{}
		for _, member := range store.squadMembers {
			if member.SquadID != squad.ID {
				continue
			}
			if member.MemberType != "agent" {
				t.Fatalf("squad %q holds a %q member, want an agent", name, member.MemberType)
			}
			roles[uuidText(member.MemberID)] = member.Role
		}
		if len(roles) != len(expected.members) {
			t.Fatalf("squad %q holds %d members, want %d", name, len(roles), len(expected.members))
		}
		for _, memberName := range expected.members {
			id := agentIDByName(t, store, memberName)
			role, ok := roles[id]
			if !ok {
				t.Fatalf("squad %q does not staff %q", name, memberName)
			}
			if memberName == expected.leader && role != "leader" {
				t.Fatalf("squad %q gives its leader role %q, want leader", name, role)
			}
			if memberName != expected.leader && role != "" {
				t.Fatalf("squad %q gives worker %q role %q, want none", name, memberName, role)
			}
		}
	}
}

// TestEnsureKeepsWhatTheWorkspaceAlreadyHas: seeding is additive, so a re-run
// fills nothing and a member's later edit survives.
func TestEnsureKeepsWhatTheWorkspaceAlreadyHas(t *testing.T) {
	store := &fakeStore{}
	workspaceID, ownerID := seed(t, store)

	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("second Ensure: %v", err)
	}
	if len(store.statuses) != 9 || len(store.agents) != 6 || len(store.squads) != 2 ||
		len(store.squadMembers) != 5 || len(store.workflows) != 1 || len(store.projects) != 1 {
		t.Fatalf("second pass changed the workspace: %d statuses, %d agents, %d squads, %d squad members, %d workflows, %d projects",
			len(store.statuses), len(store.agents), len(store.squads), len(store.squadMembers),
			len(store.workflows), len(store.projects))
	}
}

// TestEnsureRejectsABrokenDeclarationBeforeTouchingTheStore: a gate the
// platform would not read as a gate must stop seeding, not land half-written.
func TestEnsureRejectsABrokenDeclarationBeforeTouchingTheStore(t *testing.T) {
	// dev_acceptance is handed to a person; the column after it would be a
	// person too, so the workbench would store it as an ordinary column.
	broken := declaration()
	broken.Columns[7].Executor = pipeline.Executor{Kind: pipeline.ExecutorMember}

	store := &fakeStore{}
	err := pipeline.Ensure(context.Background(), store, newUUID(), newUUID(), broken)
	if err == nil {
		t.Fatal("Ensure seeded a declaration pipeline.Validate rejects")
	}
	var invalid *pipeline.ValidationError
	if !errors.As(err, &invalid) {
		t.Fatalf("Ensure returned %v, want a validation error", err)
	}
	if store.locks != 0 || len(store.statuses) != 0 || len(store.agents) != 0 {
		t.Fatal("Ensure wrote to the store before validating")
	}
}

// TestEnsureFailsOnAStoreError: every query the declaration reaches has to
// surface its own failure, or a half-seeded workspace would be committed.
func TestEnsureFailsOnAStoreError(t *testing.T) {
	methods := []string{
		"LockIssueStatusCatalog",
		"ListIssueStatusEntries",
		"CreateIssueStatusEntry",
		"ListAllAgents",
		"CreateAgent",
		"ListSquads",
		"CreateSquad",
		"ListSquadMembers",
		"AddSquadMember",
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

// TestAgentInstructionsCarryTheHardConstraints pins the rules that make the
// gates meaningful. They are prose, so only a test can catch one being edited
// away during a later copy change.
func TestAgentInstructionsCarryTheHardConstraints(t *testing.T) {
	decl := declaration()

	agents := map[string]string{}
	for _, column := range decl.Columns {
		switch column.Executor.Kind {
		case pipeline.ExecutorAgent:
			agents[column.Executor.Agent.Name] = column.Executor.Agent.Instructions
		case pipeline.ExecutorSquad:
			for _, member := range column.Executor.Squad.Members {
				agents[member.Name] = member.Instructions
			}
		}
	}
	if len(agents) != 6 {
		t.Fatalf("declaration staffs %d agents, want 6", len(agents))
	}

	// Every agent, whichever column it reaches, must leave the gates to a
	// person and must not claim evidence it did not produce.
	for name, instructions := range agents {
		for _, rule := range []string{
			"不要自行推进门禁，把状态留给人类",
			"红线自动升级、不自动降级",
			"证据必须来自真实运行记录、产物与评论",
			"agent 的自述不算证据",
		} {
			if !strings.Contains(instructions, rule) {
				t.Fatalf("agent %q does not carry the rule %q", name, rule)
			}
		}
	}

	// The 3-round cap bounds automatic rework: past it, a human decides.
	for _, name := range []string{"研发编排 Leader", "研发架构 Architect", "研发实现 Developer", "质量审查 Reviewer", "质量验证 QA"} {
		instructions := agents[name]
		if !strings.Contains(instructions, "修复轮次上限为 3 轮") {
			t.Fatalf("agent %q does not carry the 3-round rework cap", name)
		}
		if !strings.Contains(instructions, "停止自动返工并升级给人类") {
			t.Fatalf("agent %q does not stop automatic rework past the cap", name)
		}
	}

	// Independent verification: the verifier may not change what it verifies
	// against, and re-verification must be on the same commit.
	if !strings.Contains(agents["质量审查 Reviewer"], "Reviewer 不得修改验收预期") {
		t.Fatal("the Reviewer agent may change the acceptance expectations")
	}
	if !strings.Contains(agents["质量验证 QA"], "QA 复验必须基于同一提交") {
		t.Fatal("the QA agent may re-verify on a different commit")
	}
	if !strings.Contains(agents["质量验证 QA"], "候选构建必须基于最终合并 SHA") {
		t.Fatal("the QA agent may build a candidate off the final merge SHA")
	}

	// Release stays inside the human authorization and promotes one artifact.
	release := agents["发布 Agent"]
	if !strings.Contains(release, "只在 G5 授权内执行发布") {
		t.Fatal("the release agent is not bound to the G5 authorization")
	}
	if !strings.Contains(release, "同一制品晋级，不重新构建") {
		t.Fatal("the release agent may rebuild the artifact it promotes")
	}
}

// TestBaselineColumnDemandsTheRecordedInputs: later stages read these records,
// so the gate has to ask for them explicitly rather than let an agent invent
// entities.
func TestBaselineColumnDemandsTheRecordedInputs(t *testing.T) {
	for _, column := range declaration().Columns {
		if column.Key != InitialStatusKey {
			continue
		}
		for _, want := range []string{"needs", "requirements", "测试用例", "子 issue", "评论附件"} {
			if !strings.Contains(column.Instructions, want) {
				t.Fatalf("the baseline gate does not ask for %q", want)
			}
		}
		return
	}
	t.Fatalf("no column with key %q", InitialStatusKey)
}

// TestTheTwoPipelinesDoNotShareRows is the reason the keys and names here are
// prefixed: both pipelines seed the same workspace, and seeding reuses an
// existing row by key or name. A collision would silently hand this pipeline's
// issues to the nine-station agents, whose instructions are a different
// contract.
func TestTheTwoPipelinesDoNotShareRows(t *testing.T) {
	store := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()

	if err := stationflow.Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("seed nine-station pipeline: %v", err)
	}
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("seed five-stage pipeline: %v", err)
	}

	if len(store.statuses) != 19+9 {
		t.Fatalf("workspace holds %d statuses, want %d", len(store.statuses), 19+9)
	}
	if len(store.agents) != 9+6 {
		t.Fatalf("workspace holds %d agents, want %d", len(store.agents), 9+6)
	}
	if len(store.squads) != 2 {
		t.Fatalf("workspace holds %d squads, want 2", len(store.squads))
	}
	if len(store.workflows) != 2 || len(store.projects) != 2 {
		t.Fatalf("workspace holds %d workflows and %d projects, want 2 and 2",
			len(store.workflows), len(store.projects))
	}

	// Each workflow keeps its own columns and its own executors.
	workflowByName := map[string]db.IssueWorkflow{}
	for _, row := range store.workflows {
		workflowByName[row.Name] = row
	}
	nineStation, ok := workflowByName[stationflow.WorkflowName]
	if !ok {
		t.Fatalf("no workflow named %q", stationflow.WorkflowName)
	}
	fiveStage, ok := workflowByName[WorkflowName]
	if !ok {
		t.Fatalf("no workflow named %q", WorkflowName)
	}

	statusKeys := map[string]bool{}
	for _, row := range store.statuses {
		statusKeys[row.Key] = true
	}
	agentIDs := map[string]string{}
	for _, row := range store.agents {
		agentIDs[uuidText(row.ID)] = row.Name
	}
	squadIDs := map[string]string{}
	for _, row := range store.squads {
		squadIDs[uuidText(row.ID)] = row.Name
	}

	devAgentNames := map[string]bool{
		"研发编排 Leader": true, "研发架构 Architect": true, "研发实现 Developer": true,
		"质量审查 Reviewer": true, "质量验证 QA": true, "发布 Agent": true,
	}
	stationAgentNames := map[string]bool{
		"Researcher": true, "ProductAnalyst": true, "PRDWriter": true, "Designer": true,
		"Architect": true, "Splitter": true, "Developer": true, "Tester": true, "Releaser": true,
	}

	for _, steps := range []struct {
		name         string
		steps        []workflowStep
		devColumns   bool
		devExecutors bool
	}{
		{name: stationflow.WorkflowName, steps: decodeSteps(t, nineStation.Steps)},
		{name: WorkflowName, steps: decodeSteps(t, fiveStage.Steps), devColumns: true, devExecutors: true},
	} {
		if len(steps.steps) == 0 {
			t.Fatalf("workflow %q holds no steps", steps.name)
		}
		for _, step := range steps.steps {
			if !statusKeys[step.StatusKey] {
				t.Fatalf("workflow %q references status %q the workspace does not have", steps.name, step.StatusKey)
			}
			if steps.devColumns && !strings.HasPrefix(step.StatusKey, "dev_") {
				t.Fatalf("five-stage workflow holds column %q of the other pipeline", step.StatusKey)
			}
			if !steps.devColumns && strings.HasPrefix(step.StatusKey, "dev_") {
				t.Fatalf("nine-station workflow holds column %q of the other pipeline", step.StatusKey)
			}
			switch step.Handler.Type {
			case "member":
			case "agent":
				name := agentIDs[step.Handler.ID]
				if steps.devExecutors && !devAgentNames[name] {
					t.Fatalf("five-stage column %s is handed to %q, an agent of the other pipeline", step.StatusKey, name)
				}
				if !steps.devExecutors && !stationAgentNames[name] {
					t.Fatalf("nine-station column %s is handed to %q, an agent of the other pipeline", step.StatusKey, name)
				}
			case "squad":
				name := squadIDs[step.Handler.ID]
				if !steps.devExecutors {
					t.Fatalf("nine-station column %s is handed to squad %q", step.StatusKey, name)
				}
			default:
				t.Fatalf("workflow %q column %s has unknown handler %q", steps.name, step.StatusKey, step.Handler.Type)
			}
		}
	}

	// Each project is bound to its own workflow.
	projectWorkflow := map[string]string{}
	for _, row := range store.projects {
		projectWorkflow[row.Title] = uuidText(row.WorkflowID)
	}
	if projectWorkflow[stationflow.ProjectTitle] != uuidText(nineStation.ID) {
		t.Fatalf("project %q is bound to the wrong workflow", stationflow.ProjectTitle)
	}
	if projectWorkflow[ProjectTitle] != uuidText(fiveStage.ID) {
		t.Fatalf("project %q is bound to the wrong workflow", ProjectTitle)
	}
}
