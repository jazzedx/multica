package linearflow

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func newUUID() pgtype.UUID {
	return pgtype.UUID{Bytes: uuid.New(), Valid: true}
}

// mustDefaultConfig loads the built-in default configuration the tests assert
// against, so expectations stay tied to the shipped default rather than to Go
// constants.
func mustDefaultConfig(t *testing.T) Config {
	t.Helper()
	cfg, err := LoadDefault()
	if err != nil {
		t.Fatalf("load default config: %v", err)
	}
	return cfg
}

// mustDefaultFile returns the text of a file from the built-in default
// configuration, trimmed the way the loader trims it.
func mustDefaultFile(t *testing.T, path string) string {
	t.Helper()
	fsys, err := fs.Sub(defaultConfigRoot, "config/default")
	if err != nil {
		t.Fatalf("open embedded config: %v", err)
	}
	data, err := fs.ReadFile(fsys, path)
	if err != nil {
		t.Fatalf("read embedded config file %q: %v", path, err)
	}
	return strings.ReplaceAll(strings.TrimRight(string(data), "\r\n"), humanOwnerPlaceholder, "负责人")
}

// columnInstructions returns the declared instructions of one column.
func columnInstructions(t *testing.T, decl pipeline.Declaration, key string) string {
	t.Helper()
	for _, column := range decl.Columns {
		if column.Key == key {
			return column.Instructions
		}
	}
	t.Fatalf("declaration has no column %q", key)
	return ""
}

// fakeStore is an in-memory stand-in for the generated query set: it keeps
// the rows Ensure reads and writes and enforces the uniqueness rules seeding
// can trip over.
type fakeStore struct {
	statuses        []db.IssueStatus
	agents          []db.Agent
	squads          []db.Squad
	squadMembers    []db.SquadMember
	workflows       []db.IssueWorkflow
	projects        []db.Project
	workflowUpdates int
	locks           int
}

func (f *fakeStore) LockIssueStatusCatalog(context.Context, pgtype.UUID) error {
	f.locks++
	return nil
}

// assertEnsureWroteNothing checks that Ensure failed on a configuration error
// before touching the store.
func assertEnsureWroteNothing(t *testing.T) {
	t.Helper()
	store := &fakeStore{}
	if err := Ensure(context.Background(), store, newUUID(), newUUID()); err == nil {
		t.Errorf("Ensure succeeded, want the configuration error")
	}
	if store.locks != 0 || len(store.statuses) != 0 || len(store.agents) != 0 || len(store.squads) != 0 ||
		len(store.squadMembers) != 0 || len(store.workflows) != 0 || len(store.projects) != 0 {
		t.Errorf("Ensure touched the store despite an invalid configuration: locks=%d statuses=%d agents=%d squads=%d workflows=%d",
			store.locks, len(store.statuses), len(store.agents), len(store.squads), len(store.workflows))
	}
}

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

func (f *fakeStore) UpdateAgent(_ context.Context, arg db.UpdateAgentParams) (db.Agent, error) {
	for i, row := range f.agents {
		if row.ID != arg.ID {
			continue
		}
		if arg.Instructions.Valid {
			row.Instructions = arg.Instructions.String
		}
		f.agents[i] = row
		return row, nil
	}
	return db.Agent{}, errors.New("agent not found")
}

func (f *fakeStore) ListSquads(context.Context, pgtype.UUID) ([]db.Squad, error) {
	return append([]db.Squad{}, f.squads...), nil
}

func (f *fakeStore) CreateSquad(_ context.Context, arg db.CreateSquadParams) (db.Squad, error) {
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
	}
	f.squads = append(f.squads, created)
	return created, nil
}

func (f *fakeStore) ListSquadMembers(_ context.Context, squadID pgtype.UUID) ([]db.ListSquadMembersRow, error) {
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
	for i, row := range f.squadMembers {
		if row.SquadID == arg.SquadID && row.MemberType == arg.MemberType && row.MemberID == arg.MemberID {
			row.Role = arg.Role
			f.squadMembers[i] = row
			return row, nil
		}
	}
	return db.SquadMember{}, errors.New("squad member not found")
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

func (f *fakeStore) UpdateIssueWorkflow(_ context.Context, arg db.UpdateIssueWorkflowParams) (db.IssueWorkflow, error) {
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

func (f *fakeStore) RestoreIssueStatusEntry(_ context.Context, arg pipeline.RestoreIssueStatusParams) error {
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

func (f *fakeStore) UpdateIssueStatusEntry(_ context.Context, arg db.UpdateIssueStatusEntryParams) (db.IssueStatus, error) {
	for i, row := range f.statuses {
		if row.ID != arg.ID || row.IsSystem || row.ArchivedAt.Valid {
			continue
		}
		if arg.Name.Valid {
			row.Name = arg.Name.String
		}
		if arg.Description.Valid {
			row.Description = arg.Description.String
		}
		if arg.Color.Valid {
			row.Color = arg.Color.String
		}
		if arg.Icon.Valid {
			row.Icon = arg.Icon.String
		}
		if arg.Position.Valid {
			row.Position = arg.Position.Float64
		}
		f.statuses[i] = row
		return row, nil
	}
	return db.IssueStatus{}, errors.New("status not found")
}

func (f *fakeStore) agentIDByName(t *testing.T, name string) pgtype.UUID {
	t.Helper()
	for _, row := range f.agents {
		if row.Name == name {
			return row.ID
		}
	}
	t.Fatalf("no agent named %q was seeded", name)
	return pgtype.UUID{}
}

func TestDeclarationIsValidAndLinear(t *testing.T) {
	t.Setenv(EnvConfigDir, "")
	decl := mustDefaultConfig(t).Declaration
	if err := pipeline.Validate(decl); err != nil {
		t.Fatalf("declaration does not validate: %v", err)
	}
	if decl.WorkflowName != "线性研发流水线" {
		t.Fatalf("declaration workflow name = %q, want 线性研发流水线", decl.WorkflowName)
	}
	if len(decl.Squads) != 1 || decl.Squads[0].Name != "线性研发小队" || decl.Squads[0].Leader != designAgent {
		t.Fatalf("declaration squads = %+v, want one 线性研发小队 squad led by %q", decl.Squads, designAgent)
	}
	if len(decl.Squads[0].Members) != 5 {
		t.Fatalf("squad declares %d members, want 5", len(decl.Squads[0].Members))
	}
	wantKeys := []string{
		BacklogStatusKey, InitialStatusKey, DesignStatusKey, DesignReviewStatusKey, DevStatusKey,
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
	designInstructions := mustDefaultFile(t, "instructions/design.md")
	devInstructions := mustDefaultFile(t, "instructions/dev.md")
	reviewInstructions := mustDefaultFile(t, "instructions/review.md")
	testInstructions := mustDefaultFile(t, "instructions/test.md")
	mergeInstructions := mustDefaultFile(t, "instructions/merge.md")
	circuitBreakerRule := strings.TrimPrefix(byKey[DesignStatusKey].Instructions, designInstructions+"\n\n")
	if circuitBreakerRule == "" || circuitBreakerRule == byKey[DesignStatusKey].Instructions || !strings.Contains(circuitBreakerRule, "熔断规则") {
		t.Fatalf("方案设计 instructions = %q, want the design brief followed by the circuit breaker", byKey[DesignStatusKey].Instructions)
	}
	if got := byKey[BacklogStatusKey].Executor.Kind; got != pipeline.ExecutorNone {
		t.Errorf("需求池 executor = %q, want none", got)
	}
	if got := byKey[InitialStatusKey].Executor.Kind; got != pipeline.ExecutorAgent || byKey[InitialStatusKey].Executor.Agent.Name != designAgent {
		t.Errorf("待办 executor = %+v, want agent %q", byKey[InitialStatusKey].Executor, designAgent)
	}
	for _, key := range []string{DesignReviewStatusKey, ReviewStatusKey, BlockedStatusKey} {
		if got := byKey[key].Executor.Kind; got != pipeline.ExecutorMember {
			t.Errorf("%s executor = %q, want member", key, got)
		}
	}
	if byKey[BlockedStatusKey].MemberExit {
		t.Errorf("%s routes to an agent column and should not be marked a member exit", BlockedStatusKey)
	}
	for _, key := range []string{InitialStatusKey, DesignStatusKey, DevStatusKey, SelfReviewStatusKey, TestStatusKey, MergeStatusKey} {
		column := byKey[key]
		if column.Executor.Kind != pipeline.ExecutorAgent {
			t.Errorf("%s executor = %q, want agent", key, column.Executor.Kind)
		}
		if column.ConfirmBeforeAdvance {
			t.Errorf("%s ConfirmBeforeAdvance = true, want false", key)
		}
	}
	for _, key := range []string{SelfReviewStatusKey, TestStatusKey} {
		if !byKey[key].Skippable {
			t.Errorf("%s should be skippable", key)
		}
	}
	for _, key := range []string{InitialStatusKey, DesignStatusKey, DesignReviewStatusKey, DevStatusKey, ReviewStatusKey, MergeStatusKey, BlockedStatusKey, DoneStatusKey, CancelledStatusKey} {
		if byKey[key].Skippable {
			t.Errorf("%s should not be skippable", key)
		}
	}
	if byKey[DesignStatusKey].NextStatusKey != DesignReviewStatusKey || byKey[DesignStatusKey].BackStatusKey != InitialStatusKey {
		t.Errorf("方案设计 routes = next %q back %q", byKey[DesignStatusKey].NextStatusKey, byKey[DesignStatusKey].BackStatusKey)
	}
	if byKey[BacklogStatusKey].NextStatusKey != InitialStatusKey {
		t.Errorf("需求池 next = %q, want %q", byKey[BacklogStatusKey].NextStatusKey, InitialStatusKey)
	}
	if byKey[InitialStatusKey].NextStatusKey != DesignReviewStatusKey || byKey[InitialStatusKey].BackStatusKey != "" {
		t.Errorf("待办 routes = next %q back %q, want next %q and no back", byKey[InitialStatusKey].NextStatusKey, byKey[InitialStatusKey].BackStatusKey, DesignReviewStatusKey)
	}
	if got := byKey[InitialStatusKey].Instructions; got != designInstructions {
		t.Errorf("待办 instructions = %q, want the design brief", got)
	}
	if got := byKey[DesignStatusKey].Instructions; got != designInstructions+"\n\n"+circuitBreakerRule || !strings.Contains(got, "范围边界") || !strings.Contains(got, "<details>") {
		t.Errorf("方案设计 instructions = %q, want the structured design brief plus the circuit breaker", got)
	}
	if got := byKey[DevStatusKey].Instructions; got != devInstructions+"\n\n"+circuitBreakerRule || !strings.Contains(got, "feat/<任务ID>") || !strings.Contains(got, "异常处理") {
		t.Errorf("开发中 instructions = %q, want the structured dev brief plus the circuit breaker", got)
	}
	for _, key := range []string{DesignReviewStatusKey, ReviewStatusKey, MergeStatusKey} {
		if got := byKey[key].Instructions; !strings.Contains(got, circuitBreakerRule) {
			t.Errorf("%s instructions = %q, want the circuit breaker", key, got)
		}
	}
	if got := byKey[SelfReviewStatusKey].Instructions; got != reviewInstructions || !strings.Contains(got, "[REVIEW_PASS]") || !strings.Contains(got, "【熔断机制】") || !strings.Contains(got, "阻塞/需介入") {
		t.Errorf("AI 代码自审 instructions = %q, want the structured review brief with its own breaker", got)
	}
	if got := byKey[TestStatusKey].Instructions; got != testInstructions || !strings.Contains(got, "[QA_PASS]") || !strings.Contains(got, "《验收证据包》") || !strings.Contains(got, "【熔断机制】") || !strings.Contains(got, "阻塞/需介入") {
		t.Errorf("业务验证 instructions = %q, want the structured validation brief with its own breaker", got)
	}
	if got := byKey[MergeStatusKey].Instructions; got != mergeInstructions+"\n\n"+circuitBreakerRule || !strings.Contains(got, "[MERGED]") || !strings.Contains(got, "冲突文件列表") {
		t.Errorf("待合并/批量发版 instructions = %q, want the merge brief plus the circuit breaker", got)
	}
	if got := byKey[BlockedStatusKey]; !strings.Contains(got.Instructions, "达到 3 次") || !strings.Contains(got.Description, "达到 3 次") {
		t.Errorf("阻塞/需介入 = %+v, want the circuit breaker rule in its work summary", got)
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
	if byKey[ReviewStatusKey].NextStatusKey != MergeStatusKey || byKey[ReviewStatusKey].BackStatusKey != DevStatusKey {
		t.Errorf("人工验收 routes = next %q back %q", byKey[ReviewStatusKey].NextStatusKey, byKey[ReviewStatusKey].BackStatusKey)
	}
	if byKey[MergeStatusKey].NextStatusKey != DoneStatusKey || byKey[MergeStatusKey].BackStatusKey != DevStatusKey {
		t.Errorf("待合并/批量发版 routes = next %q back %q", byKey[MergeStatusKey].NextStatusKey, byKey[MergeStatusKey].BackStatusKey)
	}
	if byKey[BlockedStatusKey].NextStatusKey != DevStatusKey || byKey[BlockedStatusKey].BackStatusKey != DesignStatusKey {
		t.Errorf("阻塞/需介入 routes = next %q back %q", byKey[BlockedStatusKey].NextStatusKey, byKey[BlockedStatusKey].BackStatusKey)
	}
}

func TestEnsureSeedsLinearPipelineAndIsIdempotent(t *testing.T) {
	t.Setenv(EnvConfigDir, "")
	cfg := mustDefaultConfig(t)
	decl := cfg.Declaration
	store := &fakeStore{}
	// A workspace that already carries the declared key must reuse that active
	// status instead of failing on the name.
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
	if workflow.Name != "线性研发流水线" || workflow.InitialStatusKey != InitialStatusKey {
		t.Fatalf("workflow = %+v", workflow)
	}
	if len(store.agents) != 5 {
		t.Fatalf("got %d agents, want 5", len(store.agents))
	}
	if len(store.squads) != 1 {
		t.Fatalf("got %d squads, want 1", len(store.squads))
	}
	squad := store.squads[0]
	if squad.Name != "线性研发小队" || squad.Description != "线性研发流水线的固定小队：方案设计、开发、AI 代码自审、业务验证与合并发版" {
		t.Fatalf("squad = %+v, want the default squad name and description", squad)
	}
	if squad.LeaderID != store.agentIDByName(t, designAgent) {
		t.Fatalf("squad leader = %s, want %s", pipeline.UUIDText(squad.LeaderID), designAgent)
	}
	roles := map[string]string{}
	for _, member := range store.squadMembers {
		if member.SquadID != squad.ID {
			t.Fatalf("member %s belongs to another squad", pipeline.UUIDText(member.ID))
		}
		if member.MemberType != "agent" {
			t.Fatalf("member %s is a %q, want an agent", pipeline.UUIDText(member.ID), member.MemberType)
		}
		roles[pipeline.UUIDText(member.MemberID)] = member.Role
	}
	if len(roles) != 5 {
		t.Fatalf("squad holds %d members, want 5", len(roles))
	}
	wantRoles := map[string]string{
		designAgent: designRole,
		devAgent:    devRole,
		reviewAgent: reviewRole,
		testAgent:   testRole,
		mergeAgent:  mergeRole,
	}
	for _, name := range []string{designAgent, devAgent, reviewAgent, testAgent, mergeAgent} {
		memberID := pipeline.UUIDText(store.agentIDByName(t, name))
		role, ok := roles[memberID]
		if !ok {
			t.Fatalf("agent %q is missing from the seeded squad", name)
		}
		if want := wantRoles[name]; role != want {
			t.Fatalf("agent %q squad role = %q, want %q", name, role, want)
		}
	}
	steps, err := issueworkflow.DecodeSteps(workflow.Steps)
	if err != nil {
		t.Fatalf("seeded steps do not decode in the workflow engine: %v", err)
	}
	if len(steps) != len(mustDefaultConfig(t).Declaration.Columns) {
		t.Fatalf("got %d steps, want %d", len(steps), len(mustDefaultConfig(t).Declaration.Columns))
	}
	byKey := map[string]issueworkflow.Step{}
	for _, step := range steps {
		byKey[step.StatusKey] = step
	}
	design := byKey[DesignStatusKey]
	if design.Handler.Type != issueworkflow.HandlerAgent || design.Handler.ID == "" {
		t.Errorf("方案设计 handler = %+v", design.Handler)
	}
	if selfReview := byKey[SelfReviewStatusKey]; selfReview.Handler.Type != issueworkflow.HandlerAgent ||
		selfReview.Handler.ID != pipeline.UUIDText(store.agentIDByName(t, reviewAgent)) ||
		selfReview.ConfirmBeforeAdvance || !selfReview.Skippable || selfReview.NextStatusKey != TestStatusKey || selfReview.BackStatusKey != DevStatusKey {
		t.Errorf("AI 代码自审 step = %+v, want skippable agent with next %q and back %q", selfReview, TestStatusKey, DevStatusKey)
	}
	if design.ConfirmBeforeAdvance || design.Skippable || design.NextStatusKey != DesignReviewStatusKey || design.BackStatusKey != InitialStatusKey {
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
	if got := byKey[BacklogStatusKey].Handler; got.Type != issueworkflow.HandlerNone {
		t.Errorf("需求池 handler = %+v, want none", got)
	}
	if got := byKey[InitialStatusKey].Handler; got.Type != issueworkflow.HandlerAgent || got.ID != pipeline.UUIDText(store.agentIDByName(t, designAgent)) {
		t.Errorf("待办 handler = %+v, want agent %s", got, designAgent)
	}
	// No agent prompt holds the issue for a person; every agent advances on
	// its own and carries its escalation rule (the shared circuit breaker, or
	// the dedicated leader/developer/reviewer/tester/merger prompts), and every
	// prompt ends with the shared squad collaboration contract.
	squadCollabContract := mustDefaultFile(t, "instructions/collaboration-contract.md")
	circuitBreakerRule := strings.TrimPrefix(
		columnInstructions(t, decl, DesignStatusKey),
		mustDefaultFile(t, "instructions/design.md")+"\n\n",
	)
	wantPrompts := map[string]string{
		designAgent: mustDefaultFile(t, "agents/FlowDesigner.md"),
		devAgent:    mustDefaultFile(t, "agents/FlowDeveloper.md"),
		reviewAgent: mustDefaultFile(t, "agents/FlowReviewer.md"),
		testAgent:   mustDefaultFile(t, "agents/FlowTester.md"),
		mergeAgent:  mustDefaultFile(t, "agents/FlowMerger.md"),
	}
	for _, agent := range store.agents {
		if strings.Contains(agent.Instructions, "不要自行推进到下一环节") {
			t.Errorf("agent %q instructions hold the stage: %q", agent.Name, agent.Instructions)
		}
		breaker := strings.Contains(agent.Instructions, circuitBreakerRule) && strings.Contains(agent.Instructions, BlockedStatusKey)
		if agent.Name == designAgent {
			breaker = strings.Contains(agent.Instructions, "三通道分流规则") && strings.Contains(agent.Instructions, "熔断") && strings.Contains(agent.Instructions, "向人类汇报")
		}
		if agent.Name == devAgent {
			breaker = strings.Contains(agent.Instructions, "严禁提前创建 Pull Request") && strings.Contains(agent.Instructions, "阻塞/需介入") && strings.Contains(agent.Instructions, "最新 Commit Hash")
		}
		if agent.Name == reviewAgent {
			breaker = strings.Contains(agent.Instructions, "[REVIEW_PASS]") && strings.Contains(agent.Instructions, "文件路径 + 行号 + 问题描述 + 修复建议") && strings.Contains(agent.Instructions, "严禁亲自修改业务代码")
		}
		if agent.Name == testAgent {
			breaker = strings.Contains(agent.Instructions, "[QA_PASS]") && strings.Contains(agent.Instructions, "《验收证据包》") && strings.Contains(agent.Instructions, "严禁直接修改业务源码")
		}
		if agent.Name == mergeAgent {
			breaker = strings.Contains(agent.Instructions, "[MERGED]") && strings.Contains(agent.Instructions, "冲突文件列表") && strings.Contains(agent.Instructions, "严禁强行覆盖")
		}
		if !breaker {
			t.Errorf("agent %q instructions do not carry the circuit breaker: %q", agent.Name, agent.Instructions)
		}
		if want, ok := wantPrompts[agent.Name]; ok && agent.Instructions != want+"\n\n"+squadCollabContract {
			t.Errorf("agent %q instructions = %q, want its dedicated prompt with the shared contract", agent.Name, agent.Instructions)
		}
		if !strings.Contains(agent.Instructions, squadCollabContract) {
			t.Errorf("agent %q instructions do not carry the shared collaboration contract", agent.Name)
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
	if len(store.workflows) != 1 || len(store.projects) != 0 || len(store.agents) != 5 || len(store.squads) != 1 ||
		len(store.squadMembers) != 5 || len(store.statuses) != len(mustDefaultConfig(t).Declaration.Columns) {
		t.Fatalf("second Ensure wrote rows: statuses=%d agents=%d squads=%d squad members=%d workflows=%d projects=%d",
			len(store.statuses), len(store.agents), len(store.squads), len(store.squadMembers),
			len(store.workflows), len(store.projects))
	}
}

func TestEnsureResolvesLegacyStage4Status(t *testing.T) {
	t.Setenv(EnvConfigDir, "")
	decl := mustDefaultConfig(t).Declaration

	t.Run("active legacy status", func(t *testing.T) {
		store := &fakeStore{}
		store.statuses = append(store.statuses, db.IssueStatus{
			ID: newUUID(), Key: "stage_4", Name: "业务测试", Category: categoryStarted,
		})
		workspaceID, ownerID := newUUID(), newUUID()
		if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
			t.Fatalf("Ensure: %v", err)
		}
		if len(store.statuses) != len(decl.Columns) {
			t.Fatalf("catalog holds %d statuses, want %d", len(store.statuses), len(decl.Columns))
		}
		for _, row := range store.statuses {
			if row.Key == TestStatusKey {
				t.Fatalf("Ensure created %q beside the legacy stage_4 status", TestStatusKey)
			}
		}
		steps, err := issueworkflow.DecodeSteps(store.workflows[0].Steps)
		if err != nil {
			t.Fatalf("decode steps: %v", err)
		}
		byKey := map[string]issueworkflow.Step{}
		for _, step := range steps {
			byKey[step.StatusKey] = step
		}
		testStep, ok := byKey["stage_4"]
		if !ok {
			t.Fatalf("workflow has no step under legacy key stage_4: %+v", steps)
		}
		if testStep.Instructions != columnInstructions(t, decl, TestStatusKey) {
			t.Errorf("stage_4 instructions = %q, want the declared validation brief", testStep.Instructions)
		}
		if got := byKey[SelfReviewStatusKey].NextStatusKey; got != "stage_4" {
			t.Errorf("AI 代码自审 next = %q, want stage_4", got)
		}
	})

	t.Run("archived legacy status", func(t *testing.T) {
		store := &fakeStore{}
		archivedID := newUUID()
		store.statuses = append(store.statuses, db.IssueStatus{
			ID: archivedID, Key: "stage_4", Name: "业务测试", Category: categoryStarted,
			ArchivedAt: pgtype.Timestamptz{Time: time.Now(), Valid: true},
		})
		workspaceID, ownerID := newUUID(), newUUID()
		if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
			t.Fatalf("Ensure: %v", err)
		}
		if len(store.statuses) != len(decl.Columns) {
			t.Fatalf("catalog holds %d statuses, want %d", len(store.statuses), len(decl.Columns))
		}
		restored := false
		for _, row := range store.statuses {
			if row.Key != "stage_4" {
				continue
			}
			restored = true
			if row.ArchivedAt.Valid {
				t.Errorf("stage_4 is still archived")
			}
			if row.Name != "业务验证" {
				t.Errorf("stage_4 name = %q, want 业务验证", row.Name)
			}
		}
		if !restored {
			t.Fatalf("legacy stage_4 row was not restored")
		}
	})
}

func TestUpgradeRewritesLegacyLinearWorkflow(t *testing.T) {
	t.Setenv(EnvConfigDir, "")
	decl := mustDefaultConfig(t).Declaration
	store := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	workflowID := store.workflows[0].ID
	legacySteps := []byte(`[
		{"status_key":"todo","handler":{"type":"none","id":""},"instructions":"旧待办","next_status_key":"flow_design"},
		{"status_key":"flow_design","handler":{"type":"agent","id":"old"},"instructions":"旧方案设计","next_status_key":"flow_dev"},
		{"status_key":"flow_dev","handler":{"type":"agent","id":"old"},"instructions":"旧开发","next_status_key":"stage_4"},
		{"status_key":"stage_4","handler":{"type":"agent","id":"old"},"instructions":"旧业务测试","next_status_key":"flow_review"},
		{"status_key":"flow_review","handler":{"type":"member","id":"old"},"instructions":"旧审核","next_status_key":"flow_merge"},
		{"status_key":"flow_merge","handler":{"type":"agent","id":"old"},"instructions":"旧代码合并","next_status_key":"done"},
		{"status_key":"done","handler":{"type":"none","id":""},"instructions":"旧完成"},
		{"status_key":"cancelled","handler":{"type":"none","id":""},"instructions":"旧取消"}
	]`)
	store.workflows[0].Description = "待办→方案设计→开发→业务测试→审核→代码合并的六阶段线性研发流水线：智能体执行、每步人工确认、可跳过指定环节"
	store.workflows[0].Steps = legacySteps

	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Upgrade: %v", err)
	}

	if store.workflowUpdates != 1 {
		t.Fatalf("workflow updates = %d, want 1", store.workflowUpdates)
	}
	workflow := store.workflows[0]
	if workflow.ID != workflowID || workflow.Description != decl.WorkflowDescription {
		t.Fatalf("workflow = %+v, want the same id with the current description", workflow)
	}
	if len(store.workflows) != 1 || len(store.projects) != 0 || len(store.squads) != 1 || len(store.agents) != 5 || len(store.statuses) != len(mustDefaultConfig(t).Declaration.Columns) {
		t.Fatalf("upgrade changed rows: workflows=%d projects=%d squads=%d agents=%d statuses=%d",
			len(store.workflows), len(store.projects), len(store.squads), len(store.agents), len(store.statuses))
	}
	reviewInstructions := mustDefaultFile(t, "instructions/review.md")
	testInstructions := mustDefaultFile(t, "instructions/test.md")
	mergeInstructions := mustDefaultFile(t, "instructions/merge.md")
	circuitBreakerRule := strings.TrimPrefix(
		columnInstructions(t, decl, DesignStatusKey),
		mustDefaultFile(t, "instructions/design.md")+"\n\n",
	)
	steps, err := issueworkflow.DecodeSteps(workflow.Steps)
	if err != nil {
		t.Fatalf("upgraded steps do not decode: %v", err)
	}
	if len(steps) != len(mustDefaultConfig(t).Declaration.Columns) {
		t.Fatalf("upgraded workflow holds %d steps, want %d", len(steps), len(mustDefaultConfig(t).Declaration.Columns))
	}
	byKey := map[string]issueworkflow.Step{}
	for _, step := range steps {
		byKey[step.StatusKey] = step
	}
	for _, key := range []string{DesignReviewStatusKey, SelfReviewStatusKey, TestStatusKey, BlockedStatusKey} {
		if _, ok := byKey[key]; !ok {
			t.Errorf("upgraded workflow is missing stage %q", key)
		}
	}
	if got := byKey[DesignReviewStatusKey]; got.Handler.Type != issueworkflow.HandlerMember || got.NextStatusKey != DevStatusKey || got.BackStatusKey != DesignStatusKey {
		t.Errorf("方案确认 step = %+v", got)
	}
	if got := byKey[DesignStatusKey]; got.NextStatusKey != DesignReviewStatusKey || got.BackStatusKey != InitialStatusKey || got.ConfirmBeforeAdvance || got.Skippable {
		t.Errorf("方案设计 step = %+v", got)
	}
	if got := byKey[SelfReviewStatusKey]; got.NextStatusKey != TestStatusKey || got.BackStatusKey != DevStatusKey || got.ConfirmBeforeAdvance || !got.Skippable {
		t.Errorf("AI 代码自审 step = %+v", got)
	}
	if got := byKey[SelfReviewStatusKey].Instructions; !strings.Contains(got, reviewInstructions) {
		t.Errorf("upgraded AI 代码自审 instructions = %q, want the review brief", got)
	}
	if got := byKey[TestStatusKey].Instructions; !strings.Contains(got, testInstructions) {
		t.Errorf("upgraded 业务验证 instructions = %q, want the validation brief", got)
	}
	if got := byKey[DesignStatusKey].Instructions; !strings.Contains(got, circuitBreakerRule) || !strings.Contains(got, "<details>") {
		t.Errorf("upgraded 方案设计 instructions = %q, want the design brief and circuit breaker", got)
	}
	if got := byKey[BlockedStatusKey]; got.Handler.Type != issueworkflow.HandlerMember || got.NextStatusKey != DevStatusKey || got.BackStatusKey != DesignStatusKey {
		t.Errorf("阻塞/需介入 step = %+v", got)
	}
	if got := byKey[ReviewStatusKey]; got.NextStatusKey != MergeStatusKey || got.BackStatusKey != DevStatusKey {
		t.Errorf("人工验收 step = %+v", got)
	}
	if got := byKey[MergeStatusKey]; got.NextStatusKey != DoneStatusKey || got.BackStatusKey != DevStatusKey || got.ConfirmBeforeAdvance {
		t.Errorf("待合并/批量发版 step = %+v", got)
	}
	if got := byKey[MergeStatusKey].Instructions; !strings.Contains(got, mergeInstructions) {
		t.Errorf("upgraded 待合并/批量发版 instructions = %q, want the merge brief", got)
	}

	// A current workflow, even after a member edit, is not rewritten again.
	var raw []pipeline.StoredStep
	if err := json.Unmarshal(workflow.Steps, &raw); err != nil {
		t.Fatalf("decode raw steps: %v", err)
	}
	raw[0].Instructions = "成员手改"
	edited, err := json.Marshal(raw)
	if err != nil {
		t.Fatalf("encode edited steps: %v", err)
	}
	store.workflows[0].Steps = edited
	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("second Upgrade: %v", err)
	}
	if store.workflowUpdates != 1 || string(store.workflows[0].Steps) != string(edited) {
		t.Fatalf("current workflow was rewritten: updates=%d", store.workflowUpdates)
	}
}

func TestUpgradeRefreshesLegacyInstructionsAndStatusDescriptions(t *testing.T) {
	t.Setenv(EnvConfigDir, "")
	store := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	var raw []pipeline.StoredStep
	if err := json.Unmarshal(store.workflows[0].Steps, &raw); err != nil {
		t.Fatalf("decode steps: %v", err)
	}
	for i := range raw {
		if raw[i].StatusKey == DesignStatusKey {
			raw[i].Instructions = mustDefaultConfig(t).LegacyStageInstructions[DesignStatusKey]
			raw[i].ConfirmBeforeAdvance = true
		}
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		t.Fatalf("encode steps: %v", err)
	}
	store.workflows[0].Steps = encoded
	var wantDescription string
	for i := range store.statuses {
		if store.statuses[i].Key == DesignStatusKey {
			store.statuses[i].Description = "旧方案设计描述"
			for _, column := range mustDefaultConfig(t).Declaration.Columns {
				if column.Key == DesignStatusKey {
					wantDescription = column.Description
				}
			}
		}
	}

	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Upgrade: %v", err)
	}
	if store.workflowUpdates != 1 {
		t.Fatalf("workflow updates = %d, want 1", store.workflowUpdates)
	}
	steps, err := issueworkflow.DecodeSteps(store.workflows[0].Steps)
	if err != nil {
		t.Fatalf("decode upgraded steps: %v", err)
	}
	var design issueworkflow.Step
	for _, step := range steps {
		if step.StatusKey == DesignStatusKey {
			design = step
		}
	}
	if design.ConfirmBeforeAdvance || !strings.Contains(design.Instructions, mustDefaultFile(t, "instructions/design.md")) {
		t.Errorf("方案设计 step = %+v, want the current brief without confirmation hold", design)
	}
	for _, row := range store.statuses {
		if row.Key == DesignStatusKey && row.Description != wantDescription {
			t.Errorf("方案设计 description = %q, want %q", row.Description, wantDescription)
		}
	}

	// A member-edited instruction on the current workflow is not rewritten again.
	raw = nil
	if err := json.Unmarshal(store.workflows[0].Steps, &raw); err != nil {
		t.Fatalf("decode current steps: %v", err)
	}
	raw[0].Instructions = "成员手改"
	edited, err := json.Marshal(raw)
	if err != nil {
		t.Fatalf("encode edited steps: %v", err)
	}
	store.workflows[0].Steps = edited
	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("second Upgrade: %v", err)
	}
	if store.workflowUpdates != 1 || string(store.workflows[0].Steps) != string(edited) {
		t.Fatalf("member-edited workflow was rewritten: updates=%d", store.workflowUpdates)
	}
}

func TestUpgradeRefreshesLegacyAgentPrompts(t *testing.T) {
	t.Setenv(EnvConfigDir, "")
	store := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	wantPrompts := make(map[string]string)
	for _, agent := range mustDefaultConfig(t).Declaration.Squads[0].Members {
		wantPrompts[agent.Name] = agent.Instructions
	}
	legacyPrompt := "你负责线性研发流水线的「方案设计」环节。\n\n## 交付\n输出方案设计。\n\n## 边界\n本环节完成后保持 issue 当前状态，不要自行推进到下一环节；把交付物与结论写入评论，等待人工确认后再进入下一阶段。"
	editedPrompt := "成员自定义的审查智能体提示词"
	for i := range store.agents {
		switch store.agents[i].Name {
		case testAgent:
			store.agents[i].Instructions = editedPrompt
		default:
			store.agents[i].Instructions = legacyPrompt
		}
	}

	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Upgrade: %v", err)
	}
	for _, row := range store.agents {
		if row.Name == testAgent {
			if row.Instructions != editedPrompt {
				t.Errorf("%s instructions = %q, want member-edited prompt kept", row.Name, row.Instructions)
			}
			continue
		}
		if want := wantPrompts[row.Name]; row.Instructions != want {
			t.Errorf("%s instructions = %q, want current prompt", row.Name, row.Instructions)
		}
	}

	// A second pass leaves the refreshed prompts untouched.
	before := make([]string, len(store.agents))
	for i, row := range store.agents {
		before[i] = row.Instructions
	}
	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("second Upgrade: %v", err)
	}
	for i, row := range store.agents {
		if row.Instructions != before[i] {
			t.Errorf("%s instructions changed on second Upgrade", row.Name)
		}
	}
}

func TestUpgradeRestoresArchivedLinearStatuses(t *testing.T) {
	t.Setenv(EnvConfigDir, "")
	store := &fakeStore{}
	for _, item := range []struct{ key, name string }{
		{DesignStatusKey, "方案设计"},
		{DesignReviewStatusKey, "方案设计确认"},
		{ReviewStatusKey, "审核"},
		{MergeStatusKey, "代码合并"},
		{TestStatusKey, "业务测试"},
	} {
		store.statuses = append(store.statuses, db.IssueStatus{
			ID:         newUUID(),
			Key:        item.key,
			Name:       item.name,
			Category:   categoryStarted,
			Color:      "#000000",
			ArchivedAt: pgtype.Timestamptz{Time: time.Now(), Valid: true},
		})
	}

	workspaceID, ownerID := newUUID(), newUUID()
	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Upgrade: %v", err)
	}

	if len(store.workflows) != 1 || len(store.projects) != 0 || len(store.squads) != 1 {
		t.Fatalf("Upgrade seeded workflows=%d projects=%d squads=%d, want 1/0/1",
			len(store.workflows), len(store.projects), len(store.squads))
	}
	decl := mustDefaultConfig(t).Declaration
	wantNames := make(map[string]string, len(decl.Columns))
	wantDescriptions := make(map[string]string, len(decl.Columns))
	for _, column := range decl.Columns {
		wantNames[column.Key] = column.Name
		wantDescriptions[column.Key] = column.Description
	}
	statuses := make(map[string]db.IssueStatus, len(store.statuses))
	for _, status := range store.statuses {
		statuses[status.Key] = status
	}
	for _, key := range []string{DesignStatusKey, DesignReviewStatusKey, ReviewStatusKey, MergeStatusKey, TestStatusKey} {
		status, ok := statuses[key]
		if !ok {
			t.Fatalf("status %q is missing after Upgrade", key)
		}
		if status.ArchivedAt.Valid {
			t.Errorf("status %q is still archived", key)
		}
		if status.Name != wantNames[key] || status.Description != wantDescriptions[key] {
			t.Errorf("status %q = %q / %q, want %q / %q", key, status.Name, status.Description, wantNames[key], wantDescriptions[key])
		}
	}
	if len(store.statuses) != len(decl.Columns) {
		t.Fatalf("catalog holds %d statuses, want %d", len(store.statuses), len(decl.Columns))
	}
	steps, err := issueworkflow.DecodeSteps(store.workflows[0].Steps)
	if err != nil {
		t.Fatalf("seeded steps do not decode: %v", err)
	}
	if len(steps) != len(mustDefaultConfig(t).Declaration.Columns) {
		t.Fatalf("seeded workflow holds %d steps, want %d", len(steps), len(mustDefaultConfig(t).Declaration.Columns))
	}
}
