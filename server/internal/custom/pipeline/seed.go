package pipeline

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	// agentRuntimeMode is the mode a seeded agent records. The stations run
	// wherever the workspace's own agents run; the mode only has to be one the
	// agent table accepts.
	agentRuntimeMode = "local"
	// agentDescriptionLimit is the agent table's cap on description length.
	agentDescriptionLimit = 255

	squadMemberTypeAgent = "agent"
	squadRoleLeader      = "leader"

	// permissionModePublicTo allows workspace members to invoke an agent once a
	// matching agent_invocation_target exists.
	permissionModePublicTo = "public_to"
	// invocationTargetWorkspace shares an agent with the whole workspace.
	invocationTargetWorkspace = "workspace"
)

// StoredHandler is who an issue entering a column is handed to, in the shape
// the workflow stores.
type StoredHandler struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// StoredStep is one column of a workflow as the steps JSON stores it. A column
// without a route stores no next/back key at all, so the engine keeps falling
// back to board order.
type StoredStep struct {
	StatusKey            string        `json:"status_key"`
	Handler              StoredHandler `json:"handler"`
	Instructions         string        `json:"instructions"`
	ConfirmBeforeAdvance bool          `json:"confirm_before_advance,omitempty"`
	Skippable            bool          `json:"skippable,omitempty"`
	NextStatusKey        string        `json:"next_status_key,omitempty"`
	BackStatusKey        string        `json:"back_status_key,omitempty"`
	Strict               bool          `json:"strict,omitempty"`
	MaxReturns           int           `json:"max_returns,omitempty"`
}

// Store is the slice of the generated query set seeding needs.
type Store interface {
	LockIssueStatusCatalog(ctx context.Context, workspaceID pgtype.UUID) error
	ListIssueStatusEntries(ctx context.Context, arg db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error)
	CreateIssueStatusEntry(ctx context.Context, arg db.CreateIssueStatusEntryParams) (db.IssueStatus, error)
	ListAllAgents(ctx context.Context, workspaceID pgtype.UUID) ([]db.Agent, error)
	CreateAgent(ctx context.Context, arg db.CreateAgentParams) (db.Agent, error)
	UpdateAgent(ctx context.Context, arg db.UpdateAgentParams) (db.Agent, error)
	CreateAgentInvocationTarget(ctx context.Context, arg db.CreateAgentInvocationTargetParams) error
	ListSquads(ctx context.Context, workspaceID pgtype.UUID) ([]db.Squad, error)
	CreateSquad(ctx context.Context, arg db.CreateSquadParams) (db.Squad, error)
	ListSquadMembers(ctx context.Context, squadID pgtype.UUID) ([]db.ListSquadMembersRow, error)
	AddSquadMember(ctx context.Context, arg db.AddSquadMemberParams) (db.SquadMember, error)
	UpdateSquadMemberRole(ctx context.Context, arg db.UpdateSquadMemberRoleParams) (db.SquadMember, error)
	ListIssueWorkflows(ctx context.Context, workspaceID pgtype.UUID) ([]db.IssueWorkflow, error)
	CreateIssueWorkflow(ctx context.Context, arg db.CreateIssueWorkflowParams) (db.IssueWorkflow, error)
}

var _ Store = (*db.Queries)(nil)

// UpgradeStore is the seeding store plus the workflow rewrite Upgrade needs.
type UpgradeStore interface {
	Store
	UpdateIssueWorkflow(ctx context.Context, arg db.UpdateIssueWorkflowParams) (db.IssueWorkflow, error)
}

var _ UpgradeStore = (*db.Queries)(nil)

// RestoreIssueStatusParams identifies an archived status row and the declared
// fields to reactivate it with.
type RestoreIssueStatusParams struct {
	ID          pgtype.UUID
	WorkspaceID pgtype.UUID
	Name        string
	Description string
	Category    string
	Color       string
}

// StatusRestorer is implemented by stores that can reactivate an archived
// status row. The generated query set exposes no unarchive statement, so the
// backfill store provides it; a declaration that sets
// RestoreArchivedStatuses fails clearly when the store lacks it.
type StatusRestorer interface {
	RestoreIssueStatusEntry(ctx context.Context, arg RestoreIssueStatusParams) error
}

// StatusDescriptionUpdater is implemented by stores that can refresh an
// existing active status's description. A declaration that sets
// RefreshStatusDescriptions fails clearly when the store lacks it.
type StatusDescriptionUpdater interface {
	UpdateIssueStatusEntry(ctx context.Context, arg db.UpdateIssueStatusEntryParams) (db.IssueStatus, error)
}

// seedResult is what one seeding pass resolved before returning: the status
// keys, agents and squads it pointed the workflow at, plus the workflow row.
type seedResult struct {
	resolvedKeys map[string]string
	agentIDs     map[string]pgtype.UUID
	squadIDs     map[string]pgtype.UUID
	workflow     db.IssueWorkflow
}

// Ensure seeds one declared pipeline into one workspace. ownerID is the member
// every person-handled column is handed to: the workspace owner at creation
// time, or the owner a backfill pass found.
//
// It runs inside the caller's transaction and takes the status-catalog lock
// first, so a concurrent create and backfill cannot both seed the same
// workspace. What already exists is left alone: a workspace that renamed a
// column or re-pointed a gate keeps that. A declaration
// that fails Validate is rejected before the store is touched.
func Ensure(ctx context.Context, q Store, workspaceID, ownerID pgtype.UUID, decl Declaration) error {
	_, err := seedPipeline(ctx, q, workspaceID, ownerID, decl)
	return err
}

// Upgrade seeds the declared pipeline and rewrites a workflow of the same name
// in place when needsRewrite reports that it is still on an older column set.
// The callback receives the status keys the declaration resolves to; a
// workflow it declines is left exactly as a member last edited it. The
// workflow id stays intact, and a second pass over an already-current workflow
// writes nothing.
func Upgrade(
	ctx context.Context,
	q UpgradeStore,
	workspaceID, ownerID pgtype.UUID,
	decl Declaration,
	needsRewrite func(workflow db.IssueWorkflow, expectedKeys []string) bool,
) error {
	seeded, err := seedPipeline(ctx, q, workspaceID, ownerID, decl)
	if err != nil {
		return err
	}
	expectedKeys := make([]string, 0, len(decl.Columns))
	for _, column := range decl.Columns {
		expectedKeys = append(expectedKeys, resolvedKey(seeded.resolvedKeys, column.Key))
	}
	if !needsRewrite(seeded.workflow, expectedKeys) {
		return nil
	}
	steps, err := encodeSteps(ownerID, decl, seeded.resolvedKeys, seeded.agentIDs, seeded.squadIDs)
	if err != nil {
		return err
	}
	if _, err := q.UpdateIssueWorkflow(ctx, db.UpdateIssueWorkflowParams{
		Name:             decl.WorkflowName,
		Description:      decl.WorkflowDescription,
		InitialStatusKey: resolvedKey(seeded.resolvedKeys, decl.InitialStatusKey),
		Steps:            steps,
		ID:               seeded.workflow.ID,
		WorkspaceID:      workspaceID,
	}); err != nil {
		return fmt.Errorf("update workflow %q: %w", decl.WorkflowName, err)
	}
	return nil
}

func seedPipeline(ctx context.Context, q Store, workspaceID, ownerID pgtype.UUID, decl Declaration) (seedResult, error) {
	if err := Validate(decl); err != nil {
		return seedResult{}, err
	}
	if err := q.LockIssueStatusCatalog(ctx, workspaceID); err != nil {
		return seedResult{}, fmt.Errorf("lock issue status catalog: %w", err)
	}
	resolvedKeys, err := ensureStatuses(ctx, q, workspaceID, decl)
	if err != nil {
		return seedResult{}, err
	}
	agentIDs, err := ensureAgents(ctx, q, workspaceID, ownerID, decl)
	if err != nil {
		return seedResult{}, err
	}
	squadIDs, err := ensureSquads(ctx, q, workspaceID, ownerID, decl, agentIDs)
	if err != nil {
		return seedResult{}, err
	}
	workflow, err := ensureWorkflow(ctx, q, workspaceID, ownerID, decl, resolvedKeys, agentIDs, squadIDs)
	if err != nil {
		return seedResult{}, err
	}
	return seedResult{
		resolvedKeys: resolvedKeys,
		agentIDs:     agentIDs,
		squadIDs:     squadIDs,
		workflow:     workflow,
	}, nil
}

// sameName compares catalog names the way a member reads them, so a workspace
// that already has "开发" is not seeded a second "开发".
func sameName(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
}

// ensureStatuses creates the columns the pipeline is missing and returns the
// status key each declared column resolves to. A key that exists active is
// kept even when its name changed; with ReuseNamedStatuses an active status
// holding a missing column's name is reused under its own key; a name that
// another key already holds is otherwise skipped: the status catalog is unique
// on both, so creating either would fail, and a member's own status wins over
// a seeded one.
//
// Skipping is only safe while the column's key ends up on an active status. An
// archived row still owns its key and its name, so a workspace that archived
// such a row would leave the workflow pointing at a key the board does not
// have. With RestoreArchivedStatuses such a row is reactivated under its key
// with the declared fields; otherwise the pass decides everything before it
// writes anything: one such column fails the whole pass, nothing is created,
// and the caller's transaction rolls back what it had already written.
func ensureStatuses(ctx context.Context, q Store, workspaceID pgtype.UUID, decl Declaration) (map[string]string, error) {
	existing, err := q.ListIssueStatusEntries(ctx, db.ListIssueStatusEntriesParams{
		WorkspaceID:     workspaceID,
		IncludeArchived: true,
	})
	if err != nil {
		return nil, fmt.Errorf("list issue statuses: %w", err)
	}
	keys := make(map[string]bool, len(existing))
	names := make(map[string]bool, len(existing))
	active := make(map[string]bool, len(existing))
	activeKeyByName := make(map[string]string, len(existing))
	activeByKey := make(map[string]db.IssueStatus, len(existing))
	archivedID := make(map[string]pgtype.UUID, len(existing))
	for _, row := range existing {
		name := strings.ToLower(strings.TrimSpace(row.Name))
		keys[row.Key] = true
		names[name] = true
		if !row.ArchivedAt.Valid {
			active[row.Key] = true
			if _, seen := activeByKey[row.Key]; !seen {
				activeByKey[row.Key] = row
			}
			if _, taken := activeKeyByName[name]; !taken {
				activeKeyByName[name] = row.Key
			}
			continue
		}
		if _, taken := archivedID[row.Key]; !taken {
			archivedID[row.Key] = row.ID
		}
	}
	type restoreTarget struct {
		column Column
		id     pgtype.UUID
	}
	resolved := make(map[string]string, len(decl.Columns))
	used := make(map[string]string, len(decl.Columns))
	var create []Column
	var restore []restoreTarget
	var missing []string
	for _, column := range decl.Columns {
		name := strings.ToLower(strings.TrimSpace(column.Name))
		key := ""
		switch {
		case keys[column.Key] && active[column.Key]:
			// The workspace already has this key; keep it whatever it is called.
			key = column.Key
		case decl.ReuseNamedStatuses && activeKeyByName[name] != "":
			// Another active status already holds this name under its own key.
			key = activeKeyByName[name]
		case decl.RestoreArchivedStatuses && archivedID[column.Key].Valid && activeKeyByName[name] == "":
			// Reactivate the archived row that still owns this key.
			restore = append(restore, restoreTarget{column: column, id: archivedID[column.Key]})
			names[name] = true
			active[column.Key] = true
			activeKeyByName[name] = column.Key
			key = column.Key
		case keys[column.Key] || names[name]:
			// The key is archived or another key already holds the name, so
			// this one cannot be created.
			reason := "another status already holds that name"
			if keys[column.Key] {
				reason = "the status under that key is archived"
			}
			missing = append(missing, fmt.Sprintf("column %q needs an active status under key %q (%s)", column.Name, column.Key, reason))
			continue
		default:
			create = append(create, column)
			keys[column.Key] = true
			names[name] = true
			active[column.Key] = true
			activeKeyByName[name] = column.Key
			key = column.Key
		}
		if other, taken := used[key]; taken {
			missing = append(missing, fmt.Sprintf("columns %q and %q both resolve to status key %q", other, column.Key, key))
			continue
		}
		used[key] = column.Key
		resolved[column.Key] = key
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("workspace %s cannot seed this pipeline: %s", UUIDText(workspaceID), strings.Join(missing, "; "))
	}
	var restorer StatusRestorer
	if len(restore) > 0 {
		var ok bool
		restorer, ok = q.(StatusRestorer)
		if !ok {
			return nil, fmt.Errorf("workspace %s cannot seed this pipeline: the store cannot restore archived statuses", UUIDText(workspaceID))
		}
	}
	for _, target := range restore {
		if err := restorer.RestoreIssueStatusEntry(ctx, RestoreIssueStatusParams{
			ID:          target.id,
			WorkspaceID: workspaceID,
			Name:        target.column.Name,
			Description: target.column.Description,
			Category:    target.column.Category,
			Color:       target.column.Color,
		}); err != nil {
			return nil, fmt.Errorf("restore status %q: %w", target.column.Key, err)
		}
	}
	for _, column := range create {
		if _, err := q.CreateIssueStatusEntry(ctx, db.CreateIssueStatusEntryParams{
			WorkspaceID: workspaceID,
			Key:         column.Key,
			Name:        column.Name,
			Description: column.Description,
			Category:    column.Category,
			Color:       column.Color,
			Icon:        "",
		}); err != nil {
			return nil, fmt.Errorf("create status %q: %w", column.Key, err)
		}
	}
	if decl.RefreshStatusDescriptions {
		updater, ok := q.(StatusDescriptionUpdater)
		if !ok {
			return nil, fmt.Errorf("workspace %s cannot seed this pipeline: the store cannot refresh status descriptions", UUIDText(workspaceID))
		}
		for _, column := range decl.Columns {
			key := resolved[column.Key]
			row, exists := activeByKey[key]
			if !exists || row.IsSystem || row.Description == column.Description {
				continue
			}
			if _, err := updater.UpdateIssueStatusEntry(ctx, db.UpdateIssueStatusEntryParams{
				ID:          row.ID,
				WorkspaceID: workspaceID,
				Description: pgtype.Text{String: column.Description, Valid: true},
			}); err != nil {
				return nil, fmt.Errorf("refresh status %q description: %w", key, err)
			}
		}
	}
	return resolved, nil
}

// resolvedKey maps a declared status key to the status key seeding resolved
// it to; an empty key stays empty.
func resolvedKey(resolved map[string]string, declared string) string {
	if declared == "" {
		return ""
	}
	if key, ok := resolved[declared]; ok {
		return key
	}
	return declared
}

// declaredAgents lists every roster entry the pipeline needs, in column order
// and without repeating one an earlier column already named.
func declaredAgents(decl Declaration) []Agent {
	var agents []Agent
	seen := make(map[string]bool)
	add := func(agent Agent) {
		key := agentKey(agent.Name)
		if key == "" || seen[key] {
			return
		}
		seen[key] = true
		agents = append(agents, agent)
	}
	for _, column := range decl.Columns {
		switch column.Executor.Kind {
		case ExecutorAgent:
			add(column.Executor.Agent)
		case ExecutorSquad:
			for _, member := range column.Executor.Squad.Members {
				add(member)
			}
		}
	}
	for _, squad := range decl.Squads {
		for _, member := range squad.Members {
			add(member)
		}
	}
	for _, agent := range decl.Agents {
		add(agent)
	}
	return agents
}

// ensureAgents creates the agents the pipeline lacks and returns every agent id
// by name. Archived agents are listed too: the roster is unique on the name, so
// an archived row still owns it and the workflow has to point at that row
// rather than fail on a duplicate.
func ensureAgents(
	ctx context.Context,
	q Store,
	workspaceID, ownerID pgtype.UUID,
	decl Declaration,
) (map[string]pgtype.UUID, error) {
	existing, err := q.ListAllAgents(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("list agents: %w", err)
	}
	byName := make(map[string]db.Agent, len(existing))
	for _, row := range existing {
		byName[strings.ToLower(strings.TrimSpace(row.Name))] = row
	}
	declared := declaredAgents(decl)
	ids := make(map[string]pgtype.UUID, len(declared))
	for _, agent := range declared {
		key := agentKey(agent.Name)
		if row, ok := byName[key]; ok {
			ids[key] = row.ID
			// A seeded agent (owned by the seed's owner) is made invokable by
			// workspace members: an earlier seed created it private, so upgrade
			// the permission and always make sure the workspace target exists
			// (a failed earlier attempt must be retryable). A member's own agent
			// of the same name is left as the member configured it.
			if row.OwnerID == ownerID {
				if row.PermissionMode != permissionModePublicTo {
					if _, err := q.UpdateAgent(ctx, db.UpdateAgentParams{
						ID:             row.ID,
						PermissionMode: pgtype.Text{String: permissionModePublicTo, Valid: true},
					}); err != nil {
						return nil, fmt.Errorf("upgrade agent %q permission: %w", agent.Name, err)
					}
				}
				if err := shareAgentWithWorkspace(ctx, q, row.ID, workspaceID, ownerID); err != nil {
					return nil, fmt.Errorf("share agent %q with workspace: %w", agent.Name, err)
				}
			}
			continue
		}
		created, err := q.CreateAgent(ctx, db.CreateAgentParams{
			WorkspaceID:          workspaceID,
			Name:                 agent.Name,
			Description:          TruncateRunes(agent.Brief, agentDescriptionLimit),
			RuntimeMode:          agentRuntimeMode,
			RuntimeConfig:        []byte(`{}`),
			Visibility:           "workspace",
			MaxConcurrentTasks:   1,
			OwnerID:              ownerID,
			Instructions:         agent.Instructions,
			CustomEnv:            []byte(`{}`),
			CustomArgs:           []byte(`[]`),
			ConversationStarters: []byte(`[]`),
			PermissionMode:       permissionModePublicTo,
		})
		if err != nil {
			return nil, fmt.Errorf("create agent %q: %w", agent.Name, err)
		}
		if err := shareAgentWithWorkspace(ctx, q, created.ID, workspaceID, ownerID); err != nil {
			return nil, fmt.Errorf("share agent %q with workspace: %w", agent.Name, err)
		}
		byName[key] = created
		ids[key] = created.ID
	}
	return ids, nil
}

// shareAgentWithWorkspace adds the workspace invocation target so members other
// than the agent's owner can invoke it. The upsert is idempotent.
func shareAgentWithWorkspace(
	ctx context.Context,
	q Store,
	agentID, workspaceID, createdBy pgtype.UUID,
) error {
	return q.CreateAgentInvocationTarget(ctx, db.CreateAgentInvocationTargetParams{
		AgentID:    agentID,
		TargetType: invocationTargetWorkspace,
		TargetID:   workspaceID,
		CreatedBy:  createdBy,
	})
}

// declaredSquads lists every squad the pipeline hands a column to, in column
// order and without repeating one an earlier column already named.
func declaredSquads(decl Declaration) []Squad {
	var squads []Squad
	seen := make(map[string]bool)
	for _, column := range decl.Columns {
		if column.Executor.Kind != ExecutorSquad {
			continue
		}
		squad := column.Executor.Squad
		key := agentKey(squad.Name)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		squads = append(squads, squad)
	}
	for _, squad := range decl.Squads {
		key := agentKey(squad.Name)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		squads = append(squads, squad)
	}
	return squads
}

// ensureSquads creates the squads the pipeline lacks and returns every squad id
// by name. A squad the workspace already has under that name is kept as it is,
// only gaining the members it is missing and the role labels a member left
// blank — the roster is unique on the name, so creating a second one would
// fail.
//
// ListSquads skips archived squads, so a name an archived squad still holds
// surfaces as the create's unique violation rather than as a second squad.
func ensureSquads(
	ctx context.Context,
	q Store,
	workspaceID, ownerID pgtype.UUID,
	decl Declaration,
	agentIDs map[string]pgtype.UUID,
) (map[string]pgtype.UUID, error) {
	declared := declaredSquads(decl)
	if len(declared) == 0 {
		return nil, nil
	}
	existing, err := q.ListSquads(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("list squads: %w", err)
	}
	byName := make(map[string]db.Squad, len(existing))
	for _, row := range existing {
		byName[strings.ToLower(strings.TrimSpace(row.Name))] = row
	}
	ids := make(map[string]pgtype.UUID, len(declared))
	for _, squad := range declared {
		key := agentKey(squad.Name)
		row, ok := byName[key]
		if !ok {
			leaderID, ok := agentIDs[agentKey(squad.Leader)]
			if !ok {
				return nil, fmt.Errorf("squad %q has no agent %q to lead it", squad.Name, squad.Leader)
			}
			created, err := q.CreateSquad(ctx, db.CreateSquadParams{
				WorkspaceID: workspaceID,
				Name:        squad.Name,
				Description: squad.Description,
				LeaderID:    leaderID,
				CreatorID:   ownerID,
			})
			if err != nil {
				return nil, fmt.Errorf("create squad %q: %w", squad.Name, err)
			}
			row = created
			byName[key] = row
		}
		ids[key] = row.ID
		if err := ensureSquadMembers(ctx, q, row.ID, squad, agentIDs); err != nil {
			return nil, err
		}
	}
	return ids, nil
}

// ensureSquadMembers adds the agents the squad is missing and fills a blank
// role on a seated member from the declaration. Membership is unique on
// (squad, type, id), so an agent already in the squad keeps a role a person
// set, and a member who removed someone keeps that removal.
func ensureSquadMembers(
	ctx context.Context,
	q Store,
	squadID pgtype.UUID,
	squad Squad,
	agentIDs map[string]pgtype.UUID,
) error {
	existing, err := q.ListSquadMembers(ctx, squadID)
	if err != nil {
		return fmt.Errorf("list members of squad %q: %w", squad.Name, err)
	}
	have := make(map[pgtype.UUID]string, len(existing))
	for _, row := range existing {
		if row.MemberType == squadMemberTypeAgent {
			have[row.MemberID] = row.Role
		}
	}
	for _, member := range squad.Members {
		id, ok := agentIDs[agentKey(member.Name)]
		if !ok {
			return fmt.Errorf("squad %q has no agent %q", squad.Name, member.Name)
		}
		role := squadMemberRole(squad, member)
		if current, ok := have[id]; ok {
			if strings.TrimSpace(current) != "" || role == "" {
				continue
			}
			if _, err := q.UpdateSquadMemberRole(ctx, db.UpdateSquadMemberRoleParams{
				SquadID:    squadID,
				MemberType: squadMemberTypeAgent,
				MemberID:   id,
				Role:       role,
			}); err != nil {
				return fmt.Errorf("set role of agent %q in squad %q: %w", member.Name, squad.Name, err)
			}
			have[id] = role
			continue
		}
		if _, err := q.AddSquadMember(ctx, db.AddSquadMemberParams{
			SquadID:    squadID,
			MemberType: squadMemberTypeAgent,
			MemberID:   id,
			Role:       role,
		}); err != nil {
			return fmt.Errorf("add agent %q to squad %q: %w", member.Name, squad.Name, err)
		}
		have[id] = role
	}
	return nil
}

// squadMemberRole is the role a member carries in a squad: leader for the
// squad leader, otherwise the role the declaration gives the member.
func squadMemberRole(squad Squad, member Agent) string {
	if agentKey(member.Name) == agentKey(squad.Leader) {
		return squadRoleLeader
	}
	return strings.TrimSpace(member.Role)
}

// TruncateRunes cuts s to at most limit runes without splitting one, because
// the agent table counts characters, not bytes.
func TruncateRunes(s string, limit int) string {
	runes := []rune(strings.TrimSpace(s))
	if len(runes) <= limit {
		return string(runes)
	}
	return string(runes[:limit])
}

// UUIDText renders an id the way a workflow step stores it.
func UUIDText(id pgtype.UUID) string {
	return uuid.UUID(id.Bytes).String()
}

// ensureWorkflow creates the pipeline workflow and returns it. A workflow of the
// same name is returned untouched: its columns, handlers and instructions are
// what a member made of them, and a re-run must not undo that.
func ensureWorkflow(
	ctx context.Context,
	q Store,
	workspaceID, ownerID pgtype.UUID,
	decl Declaration,
	resolvedKeys map[string]string,
	agentIDs, squadIDs map[string]pgtype.UUID,
) (db.IssueWorkflow, error) {
	existing, err := q.ListIssueWorkflows(ctx, workspaceID)
	if err != nil {
		return db.IssueWorkflow{}, fmt.Errorf("list issue workflows: %w", err)
	}
	for _, row := range existing {
		if sameName(row.Name, decl.WorkflowName) {
			return row, nil
		}
	}
	steps, err := encodeSteps(ownerID, decl, resolvedKeys, agentIDs, squadIDs)
	if err != nil {
		return db.IssueWorkflow{}, err
	}
	created, err := q.CreateIssueWorkflow(ctx, db.CreateIssueWorkflowParams{
		WorkspaceID:      workspaceID,
		Name:             decl.WorkflowName,
		Description:      decl.WorkflowDescription,
		InitialStatusKey: resolvedKey(resolvedKeys, decl.InitialStatusKey),
		Steps:            steps,
		OwnerID:          ownerID,
	})
	if err != nil {
		return db.IssueWorkflow{}, fmt.Errorf("create workflow %q: %w", decl.WorkflowName, err)
	}
	return created, nil
}

// encodeSteps lays the columns out in flow order, each handed to the executor
// its column declares. A person-handled column is handed to the workspace
// owner; an agent or squad column to the seeded agent or squad.
func encodeSteps(
	ownerID pgtype.UUID,
	decl Declaration,
	resolvedKeys map[string]string,
	agentIDs, squadIDs map[string]pgtype.UUID,
) ([]byte, error) {
	steps := make([]StoredStep, 0, len(decl.Columns))
	for _, column := range decl.Columns {
		handler, err := resolveHandler(ownerID, column, agentIDs, squadIDs)
		if err != nil {
			return nil, err
		}
		steps = append(steps, StoredStep{
			StatusKey:            resolvedKey(resolvedKeys, column.Key),
			Handler:              handler,
			Instructions:         column.Instructions,
			ConfirmBeforeAdvance: column.ConfirmBeforeAdvance,
			Skippable:            column.Skippable,
			NextStatusKey:        resolvedKey(resolvedKeys, column.NextStatusKey),
			BackStatusKey:        resolvedKey(resolvedKeys, column.BackStatusKey),
			Strict:               column.Strict,
			MaxReturns:           column.MaxReturns,
		})
	}
	encoded, err := json.Marshal(steps)
	if err != nil {
		return nil, fmt.Errorf("encode workflow steps: %w", err)
	}
	return encoded, nil
}

func resolveHandler(
	ownerID pgtype.UUID,
	column Column,
	agentIDs, squadIDs map[string]pgtype.UUID,
) (StoredHandler, error) {
	switch column.Executor.Kind {
	case ExecutorAgent:
		id, ok := agentIDs[agentKey(column.Executor.Agent.Name)]
		if !ok {
			return StoredHandler{}, fmt.Errorf("column %q has no agent %q", column.Key, column.Executor.Agent.Name)
		}
		return StoredHandler{Type: ExecutorAgent, ID: UUIDText(id)}, nil
	case ExecutorSquad:
		id, ok := squadIDs[agentKey(column.Executor.Squad.Name)]
		if !ok {
			return StoredHandler{}, fmt.Errorf("column %q has no squad %q", column.Key, column.Executor.Squad.Name)
		}
		return StoredHandler{Type: ExecutorSquad, ID: UUIDText(id)}, nil
	case ExecutorMember:
		return StoredHandler{Type: ExecutorMember, ID: UUIDText(ownerID)}, nil
	case ExecutorNone:
		return StoredHandler{Type: ExecutorNone}, nil
	default:
		return StoredHandler{}, fmt.Errorf("column %q has unknown executor %q", column.Key, column.Executor.Kind)
	}
}
