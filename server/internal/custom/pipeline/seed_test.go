package pipeline

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var errBoom = errors.New("boom")

func newUUID() pgtype.UUID {
	return pgtype.UUID{Bytes: uuid.New(), Valid: true}
}

// fakeStore is an in-memory stand-in for the generated query set: it keeps the
// rows Ensure reads and writes, mints ids the way the database does, and
// enforces the uniqueness rules seeding can trip over — a status is unique on
// key and on lower(name) within a workspace, and so are an agent's and a
// squad's name, and a squad member on (squad, type, id).
type fakeStore struct {
	statuses          []db.IssueStatus
	agents            []db.Agent
	invocationTargets []db.AgentInvocationTarget
	squads            []db.Squad
	squadMembers      []db.SquadMember
	workflows         []db.IssueWorkflow
	locks             int
	workflowUpdates   int
	failOn            string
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

func (f *fakeStore) UpdateAgent(_ context.Context, arg db.UpdateAgentParams) (db.Agent, error) {
	if err := f.fail("UpdateAgent"); err != nil {
		return db.Agent{}, err
	}
	for i, row := range f.agents {
		if row.ID != arg.ID {
			continue
		}
		if arg.PermissionMode.Valid {
			row.PermissionMode = arg.PermissionMode.String
		}
		if arg.Instructions.Valid {
			row.Instructions = arg.Instructions.String
		}
		f.agents[i] = row
		return row, nil
	}
	return db.Agent{}, errors.New("agent not found")
}

func (f *fakeStore) CreateAgentInvocationTarget(_ context.Context, arg db.CreateAgentInvocationTargetParams) error {
	if err := f.fail("CreateAgentInvocationTarget"); err != nil {
		return err
	}
	for i, row := range f.invocationTargets {
		if row.AgentID == arg.AgentID && row.TargetType == arg.TargetType && row.TargetID == arg.TargetID {
			row.CreatedBy = arg.CreatedBy
			f.invocationTargets[i] = row
			return nil
		}
	}
	f.invocationTargets = append(f.invocationTargets, db.AgentInvocationTarget{
		ID:         newUUID(),
		AgentID:    arg.AgentID,
		TargetType: arg.TargetType,
		TargetID:   arg.TargetID,
		CreatedBy:  arg.CreatedBy,
	})
	return nil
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

func (f *fakeStore) ListSquadMembers(_ context.Context, squadID pgtype.UUID) ([]db.ListSquadMembersRow, error) {
	if err := f.fail("ListSquadMembers"); err != nil {
		return nil, err
	}
	members := []db.ListSquadMembersRow{}
	for _, row := range f.squadMembers {
		if row.SquadID == squadID {
			members = append(members, db.ListSquadMembersRow{
				ID: row.ID, SquadID: row.SquadID, MemberType: row.MemberType, MemberID: row.MemberID,
				Role: row.Role, CreatedAt: row.CreatedAt, UsePersonalRuntime: row.UsePersonalRuntime,
			})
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

func (f *fakeStore) UpdateSquadMemberRole(_ context.Context, arg db.UpdateSquadMemberRoleParams) (db.SquadMember, error) {
	if err := f.fail("UpdateSquadMemberRole"); err != nil {
		return db.SquadMember{}, err
	}
	for i, row := range f.squadMembers {
		if row.SquadID == arg.SquadID && row.MemberType == arg.MemberType && row.MemberID == arg.MemberID {
			row.Role = arg.Role
			f.squadMembers[i] = row
			return row, nil
		}
	}
	return db.SquadMember{}, errors.New("squad member not found")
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
	for i, row := range f.workflows {
		if row.ID != arg.ID || row.WorkspaceID != arg.WorkspaceID {
			continue
		}
		row.Name = arg.Name
		row.Description = arg.Description
		row.InitialStatusKey = arg.InitialStatusKey
		row.Steps = arg.Steps
		f.workflows[i] = row
		f.workflowUpdates++
		return row, nil
	}
	return db.IssueWorkflow{}, errors.New("workflow not found")
}

func (f *fakeStore) RestoreIssueStatusEntry(_ context.Context, arg RestoreIssueStatusParams) error {
	if err := f.fail("RestoreIssueStatusEntry"); err != nil {
		return err
	}
	for i, row := range f.statuses {
		if row.ID != arg.ID || !row.ArchivedAt.Valid {
			continue
		}
		row.Name = arg.Name
		row.Description = arg.Description
		row.Category = arg.Category
		row.Color = arg.Color
		row.ArchivedAt = pgtype.Timestamptz{}
		f.statuses[i] = row
		return nil
	}
	return errors.New("archived status not found")
}

func seed(t *testing.T, store *fakeStore, decl Declaration) (pgtype.UUID, pgtype.UUID) {
	t.Helper()
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID, decl); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	return workspaceID, ownerID
}

// decodeSteps reads a workflow's stored columns back, so a test asserts what
// the workbench will read rather than what the encoder intended.
func decodeSteps(t *testing.T, raw []byte) []StoredStep {
	t.Helper()
	var steps []StoredStep
	if err := json.Unmarshal(raw, &steps); err != nil {
		t.Fatalf("decode steps: %v", err)
	}
	return steps
}

func agentIDByName(t *testing.T, store *fakeStore, name string) string {
	t.Helper()
	for _, row := range store.agents {
		if row.Name == name {
			return UUIDText(row.ID)
		}
	}
	t.Fatalf("no agent named %q was seeded", name)
	return ""
}

func TestEnsureSeedsWhatTheDeclarationDeclares(t *testing.T) {
	store := &fakeStore{}
	workspaceID, ownerID := seed(t, store, validDeclaration())

	if store.locks != 1 {
		t.Fatalf("status catalog locked %d times, want 1", store.locks)
	}
	if len(store.statuses) != 5 {
		t.Fatalf("seeded %d statuses, want 5", len(store.statuses))
	}
	if len(store.agents) != 3 {
		t.Fatalf("seeded %d agents, want 3", len(store.agents))
	}
	if len(store.workflows) != 1 {
		t.Fatalf("seeded %d workflows, want 1", len(store.workflows))
	}

	workflow := store.workflows[0]
	if workflow.InitialStatusKey != "todo" {
		t.Fatalf("initial status %q, want todo", workflow.InitialStatusKey)
	}

	// The roster row a column refers to is the one the workflow hands to, and
	// it is shared with the workspace so every member can dispatch it.
	for _, agent := range store.agents {
		if agent.OwnerID != ownerID || agent.WorkspaceID != workspaceID {
			t.Fatalf("agent %q was seeded outside the workspace or without its owner", agent.Name)
		}
		if agent.PermissionMode != "public_to" {
			t.Fatalf("agent %q permission mode = %q, want public_to", agent.Name, agent.PermissionMode)
		}
	}
	if len(store.invocationTargets) != len(store.agents) {
		t.Fatalf("seeded %d invocation targets, want %d", len(store.invocationTargets), len(store.agents))
	}
	for _, target := range store.invocationTargets {
		if target.TargetType != "workspace" || target.TargetID != workspaceID || target.CreatedBy != ownerID {
			t.Fatalf("invocation target = %+v, want the workspace target created by the owner", target)
		}
	}

	steps := decodeSteps(t, workflow.Steps)
	if len(steps) != 5 {
		t.Fatalf("workflow holds %d steps, want 5", len(steps))
	}
	for index, want := range []struct {
		key     string
		kind    string
		id      string
		summary string
	}{
		{key: "todo", kind: ExecutorAgent, id: agentIDByName(t, store, "Drafter"), summary: "产出草稿并交付"},
		{key: "gate_1", kind: ExecutorMember, id: UUIDText(ownerID), summary: "确认草稿可信后放行"},
		{key: "stage_2", kind: ExecutorSquad, id: UUIDText(store.squads[0].ID), summary: "小队交付实现"},
		{key: "done", kind: ExecutorNone, id: "", summary: "终态归档"},
		{key: "cancelled", kind: ExecutorNone, id: "", summary: "终态归档"},
	} {
		step := steps[index]
		if step.StatusKey != want.key {
			t.Fatalf("column %d is %s, want %s", index, step.StatusKey, want.key)
		}
		if step.Handler.Type != want.kind || step.Handler.ID != want.id {
			t.Fatalf("column %s is handled by %s %s, want %s %s",
				step.StatusKey, step.Handler.Type, step.Handler.ID, want.kind, want.id)
		}
		if step.Instructions != want.summary {
			t.Fatalf("column %s carries %q, want %q", step.StatusKey, step.Instructions, want.summary)
		}
	}
}

func TestEnsureEncodesNextAndBack(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[0].NextStatusKey = "gate_1"
	decl.Columns[2].BackStatusKey = "todo"
	decl.Columns[2].Strict = true
	decl.Columns[2].MaxReturns = 3
	blocked := Column{
		Key: "blocked", Name: "阻塞", Category: "started", Color: "#dc2626",
		Description: "阻塞", Instructions: "阻塞", Executor: Executor{Kind: ExecutorMember}, MemberExit: true,
	}
	decl.Columns = append(decl.Columns[:3], append([]Column{blocked}, decl.Columns[3:]...)...)

	store := &fakeStore{}
	seed(t, store, decl)

	steps := decodeSteps(t, store.workflows[0].Steps)
	if steps[0].NextStatusKey != "gate_1" || steps[0].BackStatusKey != "" {
		t.Fatalf("first column routes to %q / back %q, want gate_1 / none",
			steps[0].NextStatusKey, steps[0].BackStatusKey)
	}
	if steps[2].BackStatusKey != "todo" || steps[2].NextStatusKey != "" {
		t.Fatalf("squad column routes to %q / back %q, want none / todo",
			steps[2].NextStatusKey, steps[2].BackStatusKey)
	}
	if !steps[2].Strict || steps[2].MaxReturns != 3 {
		t.Fatalf("squad column rules = strict %v max_returns %d, want true / 3", steps[2].Strict, steps[2].MaxReturns)
	}

	// A column the board order already places correctly stores no route at all,
	// so the stored JSON stays the plain status/handler/instruction triple.
	var raw []map[string]any
	if err := json.Unmarshal(store.workflows[0].Steps, &raw); err != nil {
		t.Fatalf("decode raw steps: %v", err)
	}
	if _, ok := raw[1]["next_status_key"]; ok {
		t.Fatal("a column without a route stored next_status_key")
	}
	if _, ok := raw[1]["back_status_key"]; ok {
		t.Fatal("a column without a route stored back_status_key")
	}
}

func TestEnsureUpgradesASeededAgentsPermissionMode(t *testing.T) {
	workspaceID, ownerID := newUUID(), newUUID()
	seeded := db.Agent{ID: newUUID(), WorkspaceID: workspaceID, Name: "Drafter", OwnerID: ownerID, PermissionMode: "private"}
	membersOwn := db.Agent{ID: newUUID(), WorkspaceID: workspaceID, Name: "Builder", OwnerID: newUUID(), PermissionMode: "private"}
	store := &fakeStore{agents: []db.Agent{seeded, membersOwn}}

	seedStore := func() {
		t.Helper()
		if err := Ensure(context.Background(), store, workspaceID, ownerID, validDeclaration()); err != nil {
			t.Fatalf("Ensure: %v", err)
		}
	}
	seedStore()

	if got := store.agents[0]; got.PermissionMode != "public_to" {
		t.Fatalf("seeded agent permission mode = %q, want public_to", got.PermissionMode)
	}
	if got := store.agents[1]; got.PermissionMode != "private" {
		t.Fatalf("member-owned agent permission mode = %q, want it left private", got.PermissionMode)
	}
	// The upgraded Drafter and the newly created Reviewer both gain a workspace
	// target; the member-owned Builder gains none.
	if len(store.invocationTargets) != 2 {
		t.Fatalf("got %d invocation targets, want one per seeded agent", len(store.invocationTargets))
	}
	foundDrafter := false
	for _, target := range store.invocationTargets {
		if target.AgentID == membersOwn.ID {
			t.Fatalf("member-owned agent gained an invocation target: %+v", target)
		}
		if target.AgentID == seeded.ID {
			foundDrafter = true
			if target.TargetType != "workspace" || target.TargetID != workspaceID || target.CreatedBy != ownerID {
				t.Fatalf("invocation target = %+v, want the workspace target created by the owner", target)
			}
		}
	}
	if !foundDrafter {
		t.Fatal("upgraded seeded agent has no workspace invocation target")
	}

	// A second pass finds the seeded agents already shared and writes nothing.
	seedStore()
	if len(store.invocationTargets) != 2 {
		t.Fatalf("second pass created %d invocation targets, want no new ones", len(store.invocationTargets))
	}
}

func TestEnsureSharesAnAlreadyPublicSeededAgentWithWorkspace(t *testing.T) {
	workspaceID, ownerID := newUUID(), newUUID()
	seeded := db.Agent{ID: newUUID(), WorkspaceID: workspaceID, Name: "Drafter", OwnerID: ownerID, PermissionMode: "public_to"}
	store := &fakeStore{agents: []db.Agent{seeded}}

	if err := Ensure(context.Background(), store, workspaceID, ownerID, validDeclaration()); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	found := false
	for _, target := range store.invocationTargets {
		if target.AgentID == seeded.ID && target.TargetType == "workspace" && target.TargetID == workspaceID {
			found = true
		}
	}
	if !found {
		t.Fatal("already-public seeded agent has no workspace invocation target")
	}
}

func TestEnsureSharesSeededAgentsAfterAFailedAttempt(t *testing.T) {
	workspaceID, ownerID := newUUID(), newUUID()
	seeded := db.Agent{ID: newUUID(), WorkspaceID: workspaceID, Name: "Drafter", OwnerID: ownerID, PermissionMode: "private"}
	store := &fakeStore{agents: []db.Agent{seeded}, failOn: "CreateAgentInvocationTarget"}

	if err := Ensure(context.Background(), store, workspaceID, ownerID, validDeclaration()); !errors.Is(err, errBoom) {
		t.Fatalf("Ensure = %v, want the store error", err)
	}
	// The permission upgrade landed before the target write failed; a retry
	// must still add the workspace target.
	store.failOn = ""
	if err := Ensure(context.Background(), store, workspaceID, ownerID, validDeclaration()); err != nil {
		t.Fatalf("Ensure retry: %v", err)
	}
	found := false
	for _, target := range store.invocationTargets {
		if target.AgentID == seeded.ID && target.TargetType == "workspace" && target.TargetID == workspaceID {
			found = true
		}
	}
	if !found {
		t.Fatal("retry did not share the seeded agent with the workspace")
	}
}

func TestEnsureSeedsASquadColumn(t *testing.T) {
	store := &fakeStore{}
	workspaceID, ownerID := seed(t, store, validDeclaration())

	if len(store.squads) != 1 {
		t.Fatalf("seeded %d squads, want 1", len(store.squads))
	}
	squad := store.squads[0]
	if squad.WorkspaceID != workspaceID || squad.CreatorID != ownerID {
		t.Fatal("squad was seeded outside the workspace or without its creator")
	}
	if squad.Name != "交付小队" || squad.Description != "实现与自测" {
		t.Fatalf("squad is %q / %q, want 交付小队 / 实现与自测", squad.Name, squad.Description)
	}

	leaderID := agentIDByName(t, store, "Builder")
	if UUIDText(squad.LeaderID) != leaderID {
		t.Fatalf("squad leader is %s, want the Builder agent %s", UUIDText(squad.LeaderID), leaderID)
	}

	roles := map[string]string{}
	for _, member := range store.squadMembers {
		if member.SquadID != squad.ID {
			t.Fatalf("member %s belongs to another squad", UUIDText(member.ID))
		}
		if member.MemberType != "agent" {
			t.Fatalf("member %s is a %q, want an agent", UUIDText(member.ID), member.MemberType)
		}
		roles[UUIDText(member.MemberID)] = member.Role
	}
	if len(roles) != 2 {
		t.Fatalf("squad holds %d members, want 2", len(roles))
	}
	if roles[leaderID] != "leader" {
		t.Fatalf("leader role is %q, want leader", roles[leaderID])
	}
	if role := roles[agentIDByName(t, store, "Reviewer")]; role != "" {
		t.Fatalf("worker role is %q, want none", role)
	}
}

func TestEnsureSeedsAndBackfillsSquadMemberRoles(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[2].Executor.Squad.Members[1].Role = "reviewer"

	store := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID, decl); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	leaderID := agentIDByName(t, store, "Builder")
	reviewerID := agentIDByName(t, store, "Reviewer")
	roleOf := func(store *fakeStore, id string) string {
		for _, member := range store.squadMembers {
			if UUIDText(member.MemberID) == id {
				return member.Role
			}
		}
		t.Fatalf("agent %s is not in a squad", id)
		return ""
	}
	if role := roleOf(store, leaderID); role != "leader" {
		t.Fatalf("leader role = %q, want leader", role)
	}
	if role := roleOf(store, reviewerID); role != "reviewer" {
		t.Fatalf("worker role = %q, want reviewer", role)
	}

	// A seated member whose role is blank gains the declared role, while a
	// role a person already set is kept across later seeds.
	blank := &fakeStore{}
	if err := Ensure(context.Background(), blank, workspaceID, ownerID, validDeclaration()); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if role := roleOf(blank, agentIDByName(t, blank, "Reviewer")); role != "" {
		t.Fatalf("worker role = %q, want none", role)
	}
	if err := Ensure(context.Background(), blank, workspaceID, ownerID, decl); err != nil {
		t.Fatalf("Ensure with roles: %v", err)
	}
	if role := roleOf(blank, agentIDByName(t, blank, "Reviewer")); role != "reviewer" {
		t.Fatalf("backfilled worker role = %q, want reviewer", role)
	}
	changed := validDeclaration()
	changed.Columns[2].Executor.Squad.Members[1].Role = "qa"
	if err := Ensure(context.Background(), blank, workspaceID, ownerID, changed); err != nil {
		t.Fatalf("Ensure with another role: %v", err)
	}
	if role := roleOf(blank, agentIDByName(t, blank, "Reviewer")); role != "reviewer" {
		t.Fatalf("seeded worker role = %q, want the existing reviewer role kept", role)
	}
}

func TestEnsureKeepsWhatTheWorkspaceAlreadyHas(t *testing.T) {
	store := &fakeStore{}
	workspaceID, ownerID := seed(t, store, validDeclaration())

	if err := Ensure(context.Background(), store, workspaceID, ownerID, validDeclaration()); err != nil {
		t.Fatalf("second Ensure: %v", err)
	}
	if len(store.statuses) != 5 || len(store.agents) != 3 || len(store.squads) != 1 ||
		len(store.squadMembers) != 2 || len(store.workflows) != 1 {
		t.Fatalf("second pass changed the workspace: %d statuses, %d agents, %d squads, %d squad members, %d workflows",
			len(store.statuses), len(store.agents), len(store.squads), len(store.squadMembers),
			len(store.workflows))
	}
}

func TestEnsureFillsAMembersOwnSquadInsteadOfCreatingASecondOne(t *testing.T) {
	builder := db.Agent{ID: newUUID(), Name: "Builder", OwnerID: newUUID()}
	ownSquad := db.Squad{ID: newUUID(), Name: "交付小队", LeaderID: builder.ID}
	store := &fakeStore{agents: []db.Agent{builder}, squads: []db.Squad{ownSquad}}

	seed(t, store, validDeclaration())

	if len(store.squads) != 1 || store.squads[0].ID != ownSquad.ID {
		t.Fatalf("seeded %d squads, want the workspace's own one", len(store.squads))
	}
	if len(store.agents) != 3 {
		t.Fatalf("seeded %d agents, want 3 (the workspace's Builder is reused)", len(store.agents))
	}
	members := 0
	for _, member := range store.squadMembers {
		if member.SquadID == ownSquad.ID {
			members++
		}
	}
	if members != 2 {
		t.Fatalf("squad holds %d members, want 2", members)
	}
}

// A column the workspace cannot give an active status must stop the whole
// pass: an archived row still owns its key and its name in the catalog, so
// seeding would skip the column and the workflow would point at a key the
// board does not have. The refusal names the workspace, the column and the
// key, and leaves the workspace exactly as it was.
func TestEnsureRefusesAColumnWithoutAnActiveStatus(t *testing.T) {
	archived := func(key, name string) db.IssueStatus {
		return db.IssueStatus{
			ID:         newUUID(),
			Key:        key,
			Name:       name,
			ArchivedAt: pgtype.Timestamptz{Time: time.Now(), Valid: true},
		}
	}
	cases := map[string][]db.IssueStatus{
		"an archived status holds the column's name": {archived("old_gate", "G1 确认")},
		"an archived status holds the column's key":  {archived("gate_1", "旧确认")},
	}
	for name, statuses := range cases {
		t.Run(name, func(t *testing.T) {
			store := &fakeStore{statuses: statuses}
			workspaceID := newUUID()

			err := Ensure(context.Background(), store, workspaceID, newUUID(), validDeclaration())
			if err == nil {
				t.Fatal("Ensure seeded a workflow whose column has no active status")
			}
			for _, want := range []string{UUIDText(workspaceID), "G1 确认", "gate_1"} {
				if !strings.Contains(err.Error(), want) {
					t.Fatalf("error %q does not name %q", err, want)
				}
			}
			if len(store.statuses) != len(statuses) || len(store.agents) != 0 || len(store.squads) != 0 ||
				len(store.squadMembers) != 0 || len(store.workflows) != 0 {
				t.Fatalf("the refused pass wrote rows: %d statuses, %d agents, %d squads, %d squad members, %d workflows",
					len(store.statuses), len(store.agents), len(store.squads), len(store.squadMembers),
					len(store.workflows))
			}
		})
	}
}

// A member who renamed a column keeps their name: the key is what the workflow
// addresses, so an active status under the declared key is reused as it is.
func TestEnsureKeepsAMembersRenamedColumn(t *testing.T) {
	store := &fakeStore{statuses: []db.IssueStatus{{ID: newUUID(), Key: "gate_1", Name: "成员改过的名字"}}}

	seed(t, store, validDeclaration())

	if len(store.statuses) != 5 {
		t.Fatalf("seeded %d statuses, want 5 (the workspace's own gate_1 is reused)", len(store.statuses))
	}
	steps := decodeSteps(t, store.workflows[0].Steps)
	if steps[1].StatusKey != "gate_1" || steps[1].Handler.Type != ExecutorMember {
		t.Fatalf("column 2 is %+v, want the person-handled gate_1", steps[1])
	}
}

// A workspace whose catalog already holds a column's name under another key
// can still take the pipeline: with ReuseNamedStatuses the column takes over
// that active status and the workflow's initial key and routes are remapped to
// its key, while no second status of that name is created.
func TestEnsureReusesAnExistingStatusOfTheSameName(t *testing.T) {
	store := &fakeStore{statuses: []db.IssueStatus{{
		ID: newUUID(), Key: "legacy_stage", Name: "待办", Category: "started",
	}}}
	decl := validDeclaration()
	decl.ReuseNamedStatuses = true
	decl.Columns[1].BackStatusKey = "todo"

	// Without the flag the same declaration is refused instead of remapped.
	withoutReuse := validDeclaration()
	if err := Ensure(context.Background(), store, newUUID(), newUUID(), withoutReuse); err == nil {
		t.Fatal("Ensure seeded a duplicate-named column without ReuseNamedStatuses")
	}

	seed(t, store, decl)

	if len(store.statuses) != 5 {
		t.Fatalf("seeded %d statuses, want 5 (legacy_stage is reused, gate_1/stage_2/done/cancelled created)", len(store.statuses))
	}
	workflow := store.workflows[0]
	if workflow.InitialStatusKey != "legacy_stage" {
		t.Fatalf("initial status key = %q, want the reused legacy_stage", workflow.InitialStatusKey)
	}
	steps := decodeSteps(t, workflow.Steps)
	if steps[0].StatusKey != "legacy_stage" {
		t.Fatalf("column 1 key = %q, want legacy_stage", steps[0].StatusKey)
	}
	if steps[1].BackStatusKey != "legacy_stage" {
		t.Fatalf("column 2 back route = %q, want the remapped legacy_stage", steps[1].BackStatusKey)
	}
}

func TestEnsureRejectsAnInvalidDeclarationBeforeTouchingTheStore(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[1].Executor = Executor{Kind: ExecutorMember}
	decl.Columns[2].Executor = Executor{Kind: ExecutorMember}

	store := &fakeStore{}
	err := Ensure(context.Background(), store, newUUID(), newUUID(), decl)
	if err == nil {
		t.Fatal("Ensure seeded a declaration Validate rejects")
	}
	var invalid *ValidationError
	if !errors.As(err, &invalid) {
		t.Fatalf("Ensure returned %v, want a validation error", err)
	}
	if store.locks != 0 || len(store.statuses) != 0 {
		t.Fatal("Ensure wrote to the store before validating")
	}
}

func TestEnsureFailsOnAStoreError(t *testing.T) {
	methods := []string{
		"LockIssueStatusCatalog",
		"ListIssueStatusEntries",
		"CreateIssueStatusEntry",
		"ListAllAgents",
		"CreateAgent",
		"CreateAgentInvocationTarget",
		"UpdateAgent",
		"ListSquads",
		"CreateSquad",
		"ListSquadMembers",
		"AddSquadMember",
		"ListIssueWorkflows",
		"CreateIssueWorkflow",
	}
	for _, method := range methods {
		t.Run(method, func(t *testing.T) {
			workspaceID, ownerID := newUUID(), newUUID()
			store := &fakeStore{failOn: method}
			if method == "UpdateAgent" {
				// UpdateAgent only runs when a seeded agent already exists.
				store.agents = []db.Agent{{
					ID: newUUID(), WorkspaceID: workspaceID, Name: "Drafter",
					OwnerID: ownerID, PermissionMode: "private",
				}}
			}
			err := Ensure(context.Background(), store, workspaceID, ownerID, validDeclaration())
			if !errors.Is(err, errBoom) {
				t.Fatalf("Ensure returned %v, want the store error", err)
			}
		})
	}
}

func TestEnsureRestoresAnArchivedStatusWhenOptedIn(t *testing.T) {
	archived := db.IssueStatus{
		ID:          newUUID(),
		Key:         "gate_1",
		Name:        "旧确认",
		Category:    "started",
		Description: "旧说明",
		Color:       "#000000",
		ArchivedAt:  pgtype.Timestamptz{Time: time.Now(), Valid: true},
	}
	store := &fakeStore{statuses: []db.IssueStatus{archived}}
	decl := validDeclaration()
	decl.RestoreArchivedStatuses = true

	seed(t, store, decl)

	if len(store.statuses) != 5 {
		t.Fatalf("seeded catalog holds %d statuses, want 5", len(store.statuses))
	}
	got := store.statuses[0]
	if got.ID != archived.ID || got.ArchivedAt.Valid || got.Name != "G1 确认" || got.Description != "人工确认" || got.Category != "started" || got.Color != "#6b7280" {
		t.Fatalf("archived status was not restored from the declaration: %+v", got)
	}
	if steps := decodeSteps(t, store.workflows[0].Steps); steps[1].StatusKey != "gate_1" {
		t.Fatalf("gate column = %+v, want gate_1", steps[1])
	}
}

func TestUpgradeRewritesAnOlderWorkflowInPlace(t *testing.T) {
	store := &fakeStore{}
	decl := validDeclaration()
	workspaceID, ownerID := seed(t, store, decl)
	originalID := store.workflows[0].ID
	oldSteps := []byte(`[{"status_key":"stage_1","handler":{"type":"agent","id":""},"instructions":"旧步骤"}]`)
	store.workflows[0].Description = "旧描述"
	store.workflows[0].Steps = oldSteps

	var expected []string
	err := Upgrade(context.Background(), store, workspaceID, ownerID, decl, func(workflow db.IssueWorkflow, keys []string) bool {
		if workflow.ID != originalID {
			t.Errorf("workflow id = %s, want %s", UUIDText(workflow.ID), UUIDText(originalID))
		}
		expected = keys
		return true
	})
	if err != nil {
		t.Fatalf("Upgrade: %v", err)
	}
	if len(expected) != 5 || expected[0] != "todo" || expected[1] != "gate_1" || expected[2] != "stage_2" || expected[3] != "done" || expected[4] != "cancelled" {
		t.Fatalf("expected keys = %v, want the declaration's five resolved keys", expected)
	}
	workflow := store.workflows[0]
	if workflow.ID != originalID || workflow.Description != decl.WorkflowDescription {
		t.Fatalf("workflow was replaced instead of rewritten: %+v", workflow)
	}
	if store.workflowUpdates != 1 {
		t.Fatalf("workflow updates = %d, want 1", store.workflowUpdates)
	}
	steps := decodeSteps(t, workflow.Steps)
	if len(steps) != 5 || steps[0].Instructions != "产出草稿并交付" || steps[2].StatusKey != "stage_2" {
		t.Fatalf("rewritten steps = %+v", steps)
	}
	if len(store.workflows) != 1 || len(store.squads) != 1 || len(store.squadMembers) != 2 || len(store.agents) != 3 {
		t.Fatalf("upgrade changed seeded rows: workflows=%d squads=%d members=%d agents=%d",
			len(store.workflows), len(store.squads), len(store.squadMembers), len(store.agents))
	}

	// A predicate that finds the workflow current leaves it untouched, edits included.
	edited := []byte(`[{"status_key":"stage_1","handler":{"type":"none","id":""},"instructions":"成员手改"}]`)
	store.workflows[0].Steps = edited
	if err := Upgrade(context.Background(), store, workspaceID, ownerID, decl, func(db.IssueWorkflow, []string) bool {
		return false
	}); err != nil {
		t.Fatalf("second Upgrade: %v", err)
	}
	if store.workflowUpdates != 1 || string(store.workflows[0].Steps) != string(edited) {
		t.Fatalf("current workflow was rewritten: updates=%d steps=%s", store.workflowUpdates, store.workflows[0].Steps)
	}
}

func TestEnsureSeedsADeclaredSquad(t *testing.T) {
	store := &fakeStore{}
	decl := validDeclaration()
	decl.Squads = []Squad{{
		Name:        "独立小队",
		Description: "不处理工位的固定小队",
		Leader:      "Drafter",
		Members:     []Agent{{Name: "Drafter", Brief: "写草稿", Instructions: "你写草稿。"}},
	}}

	seed(t, store, decl)

	if len(store.squads) != 2 {
		t.Fatalf("seeded %d squads, want the column squad and the declared standalone squad", len(store.squads))
	}
	squad := store.squads[1]
	if squad.Name != "独立小队" || squad.Description != "不处理工位的固定小队" {
		t.Fatalf("standalone squad = %q / %q, want 独立小队 / 不处理工位的固定小队", squad.Name, squad.Description)
	}
	if got := UUIDText(squad.LeaderID); got != agentIDByName(t, store, "Drafter") {
		t.Fatalf("squad leader = %s, want Drafter", got)
	}
	var members int
	for _, member := range store.squadMembers {
		if member.SquadID == squad.ID {
			members++
		}
	}
	if members != 1 {
		t.Fatalf("standalone squad holds %d members, want 1", members)
	}
}
