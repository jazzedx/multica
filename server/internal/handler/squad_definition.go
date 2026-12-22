package handler

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/inbox"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// Read permission is distinct from permission to execute the author's agent.
func (h *Handler) canUseSquadDefinition(ctx context.Context, source db.Agent, user pgtype.UUID) bool {
	if !user.Valid || !source.ShareDefinition || source.ArchivedAt.Valid || source.DefinitionSourceID.Valid || source.PermissionMode != "public_to" || !source.OwnerID.Valid {
		return false
	}
	source.ShareDefinition = false
	return h.invokeAgentDecision(ctx, source, "member", uuidToString(user), "", uuidToString(source.WorkspaceID))
}

// A roster mention can come from a human or a trusted delegation chain.
// Never infer the requester from the issue creator, squad owner or leader.
func (h *Handler) squadDefinitionRoute(ctx context.Context, issue db.Issue, agent db.Agent, kind, actor string, opts commentTriggerComputeOptions) (pgtype.UUID, pgtype.UUID, error) {
	var squadID, user pgtype.UUID
	var author db.AgentTaskQueue
	if issue.AssigneeType.String == "squad" {
		squadID = issue.AssigneeID
	}
	if kind == "member" {
		user, _ = util.ParseUUID(actor)
	}
	if kind == "agent" && opts.AuthoringTaskID.Valid {
		task, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: opts.AuthoringTaskID, WorkspaceID: issue.WorkspaceID})
		if err != nil {
			return squadID, user, err
		}
		if task.IssueID == issue.ID && uuidToString(task.AgentID) == actor {
			author = task
			if task.SquadID.Valid {
				squadID = task.SquadID
			}
			if task.OriginatorUserID.Valid && uuidToString(task.OriginatorUserID) == opts.OriginatorUserID {
				user = task.OriginatorUserID
			}
		}
	}
	if !squadID.Valid {
		return pgtype.UUID{}, user, nil
	}
	shared, err := h.Queries.HasSquadDefinition(ctx, db.HasSquadDefinitionParams{SquadID: squadID, WorkspaceID: issue.WorkspaceID, MemberID: agent.ID})
	if err != nil || !shared {
		return pgtype.UUID{}, user, err
	}
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: squadID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return squadID, user, err
	}
	if squad.ArchivedAt.Valid || squad.LeaderID == agent.ID ||
		(service.SquadDefinitionSource(author).Valid && !h.currentSquadDefinition(ctx, author, issue.WorkspaceID)) {
		// A roster entry that cannot be used must never become a direct invocation.
		return squadID, pgtype.UUID{}, nil
	}
	return squadID, user, nil
}

// A member wakes their own leader. A worker can return a result only on
// the assigned issue and only to the member who authorized that run. The error
// is errWorkflowSquadSetup, errWorkflowSquadAccess, ErrDefinitionUnavailable for
// a leader that is no longer shared, or a failed lookup.
func (h *Handler) squadCommentLeader(ctx context.Context, issue db.Issue, squad db.Squad, source db.Agent, kind, actor string, opts commentTriggerComputeOptions) (db.Agent, error) {
	if !source.ShareDefinition {
		person := opts.OriginatorUserID
		if kind == "member" {
			person = actor
		}
		return h.ordinarySquadLeader(ctx, source, parseUUIDOrInvalid(person))
	}
	if squad.ArchivedAt.Valid || squad.LeaderID != source.ID || squad.WorkspaceID != issue.WorkspaceID {
		return db.Agent{}, errWorkflowSquadAccess
	}
	if kind == "member" {
		return h.sharedLeaderExecutor(ctx, source, parseUUIDOrInvalid(actor), actor)
	}
	if kind != "agent" {
		return db.Agent{}, errWorkflowSquadAccess
	}
	if uuidToString(source.OwnerID) == opts.OriginatorUserID {
		return source, nil
	}
	if !opts.AuthoringTaskID.Valid ||
		issue.AssigneeType.String != "squad" || issue.AssigneeID != squad.ID {
		return db.Agent{}, errWorkflowSquadAccess
	}
	worker, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: opts.AuthoringTaskID, WorkspaceID: issue.WorkspaceID})
	if err != nil || worker.IssueID != issue.ID || worker.IsLeaderTask || uuidToString(worker.AgentID) != actor {
		return db.Agent{}, errWorkflowSquadAccess
	}
	if service.SquadDefinitionSource(worker).Valid {
		if worker.SquadID != squad.ID || !h.currentSquadDefinition(ctx, worker, issue.WorkspaceID) {
			return db.Agent{}, errWorkflowSquadAccess
		}
	} else {
		// Ordinary workers inherit usage attribution only. Require an
		// actual delegation from this member's current leader on this issue.
		if worker.UsageSquadID != squad.ID || !worker.DelegatedFromTaskID.Valid || !h.isSquadAgentMember(ctx, squad, worker.AgentID) {
			return db.Agent{}, errWorkflowSquadAccess
		}
		parent, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: worker.DelegatedFromTaskID, WorkspaceID: issue.WorkspaceID})
		if err != nil || parent.IssueID != issue.ID || parent.OriginatorUserID != worker.OriginatorUserID || !h.currentSquadLeaderTask(ctx, parent, squad) {
			return db.Agent{}, errWorkflowSquadAccess
		}
	}
	leader, err := h.sharedLeaderExecutor(ctx, source, worker.OriginatorUserID, opts.OriginatorUserID)
	if err == nil && leader.ID == worker.AgentID {
		return db.Agent{}, errWorkflowSquadAccess
	}
	return leader, err
}

// ordinarySquadLeader is the leader of a squad whose leader is not shared. It
// leads as it is, except for a person whose copy of it stopped working when
// sharing ended: the error is then ErrDefinitionUnavailable. A leader that is
// itself a personal copy is judged by the callers' own gates.
func (h *Handler) ordinarySquadLeader(ctx context.Context, leader db.Agent, person pgtype.UUID) (db.Agent, error) {
	if leader.DefinitionSourceID.Valid {
		return leader, nil
	}
	role := db.Squad{WorkspaceID: leader.WorkspaceID, LeaderID: leader.ID}
	executor, err := agentinvoke.ResolveExecutor(ctx, h.Queries, agentinvoke.ExecutorRequest{WorkspaceID: leader.WorkspaceID, Target: leader, Squad: &role, Person: person})
	return executor.Agent, err
}

// squadDefinitionClaimAllowed reports whether the task may run the shared
// definition on this runtime, and returns that definition. runtimeOwner is the
// owner of task.RuntimeID as the caller already resolved it.
func (h *Handler) squadDefinitionClaimAllowed(ctx context.Context, task db.AgentTaskQueue, agent db.Agent, runtimeOwner pgtype.UUID) (db.Agent, bool) {
	user := task.OriginatorUserID
	if !user.Valid || user != runtimeOwner || user != agent.OwnerID || !agent.RuntimeID.Valid || task.RuntimeID != agent.RuntimeID {
		return db.Agent{}, false
	}
	source, ok := h.sharedDefinition(ctx, agent)
	// For a personal copy sharedDefinition already applied the definition
	// grant to its owner; the owner running their own definition gets the
	// sharing checks here.
	if !ok || source.ID != service.SquadDefinitionSource(task) || (!agent.DefinitionSourceID.Valid && !h.canUseSquadDefinition(ctx, source, user)) {
		return db.Agent{}, false
	}
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: task.SquadID, WorkspaceID: agent.WorkspaceID})
	if err != nil || squad.ArchivedAt.Valid || squad.LeaderID == agent.ID {
		return db.Agent{}, false
	}
	if task.IsLeaderTask {
		// Leadership comes only from the current squad leader, never a worker slot.
		if !agent.DefinitionSourceID.Valid || source.ID != squad.LeaderID || task.AgentID != agent.ID {
			return db.Agent{}, false
		}
	} else {
		shared, err := h.Queries.HasSquadDefinition(ctx, db.HasSquadDefinitionParams{SquadID: squad.ID, WorkspaceID: agent.WorkspaceID, MemberID: source.ID})
		if err != nil || !shared {
			return db.Agent{}, false
		}
	}
	// PersonalSquadAgent without its runtime lookup: the runtime is the
	// caller's, already known to belong to user. The owner's own definition
	// is its own executor; a copy must be the owner's only active one.
	if agent.DefinitionSourceID.Valid {
		copies, err := h.Queries.ListSquadPersonalExecutors(ctx, db.ListSquadPersonalExecutorsParams{OwnerID: user, WorkspaceID: source.WorkspaceID, SourceID: source.ID})
		if err != nil || len(copies) != 1 || copies[0].ID != agent.ID || copies[0].PermissionMode != "private" || copies[0].RuntimeID != task.RuntimeID {
			return db.Agent{}, false
		}
	}
	return source, true
}

// A personal leader must still have the same source, grant, copy and machine.
// An ordinary leader task continues to match only the squad's own leader ID.
func (h *Handler) currentSquadLeaderTask(ctx context.Context, task db.AgentTaskQueue, squad db.Squad) bool {
	if !task.IsLeaderTask || task.SquadID != squad.ID || squad.ArchivedAt.Valid {
		return false
	}
	source := service.SquadDefinitionSource(task)
	if !source.Valid {
		return task.AgentID == squad.LeaderID
	}
	return source == squad.LeaderID && h.currentSquadDefinition(ctx, task, squad.WorkspaceID)
}

func (h *Handler) currentSquadDefinition(ctx context.Context, task db.AgentTaskQueue, ws pgtype.UUID) bool {
	agent, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: task.AgentID, WorkspaceID: ws})
	if err != nil {
		return false
	}
	runtime, err := h.Queries.GetAgentRuntimeForWorkspace(ctx, db.GetAgentRuntimeForWorkspaceParams{ID: task.RuntimeID, WorkspaceID: ws})
	if err != nil {
		return false
	}
	_, ok := h.squadDefinitionClaimAllowed(ctx, task, agent, runtime.OwnerID)
	return ok
}

type definitionSetup struct {
	user   pgtype.UUID
	source db.Agent
}

func (h *Handler) notifyDefinitionSetup(ctx context.Context, issue db.Issue, setup definitionSetup) {
	member, err := h.getWorkspaceMember(ctx, uuidToString(setup.user), uuidToString(issue.WorkspaceID))
	if err != nil {
		return
	}
	access, err := projectaccess.ForMember(ctx, h.Queries, member)
	if err != nil || !access.CanSeeProject(issue.ProjectID) {
		return
	}
	details, _ := json.Marshal(map[string]string{"definition_id": uuidToString(setup.source.ID), "reason": "squad_definition_setup"})
	title := "Choose your computer for " + setup.source.Name
	body := "Open the shared agent " + setup.source.Name + " in Agents, choose your own computer to create your copy, then mention the agent again. If you already have several copies, archive all but one."
	if user, err := h.Queries.GetUser(ctx, setup.user); err == nil && strings.HasPrefix(user.Language.String, "zh") {
		title = "请为「" + setup.source.Name + "」绑定自己的电脑"
		body = "打开共享智能体，选择你的电脑创建你的副本。之后请在任务中再次提及该智能体。如果已有多个副本，请只保留一个，归档其余副本。"
	}
	_, _, err = inbox.Deliver(ctx, h.Queries, h.Bus, inbox.Notification{Params: db.CreateInboxItemParams{
		ID: dbid.NewV7(), WorkspaceID: issue.WorkspaceID, RecipientType: "member", RecipientID: setup.user, Type: "task_failed", Severity: "action_required", IssueID: issue.ID,
		Title: title,
		Body:  pgtype.Text{String: body, Valid: true}, Details: details,
	}})
	if err != nil {
		slog.Warn("squad definition setup notice failed", "error", err)
	}
}
