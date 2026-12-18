package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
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
	if issue.AssigneeType.String == "squad" {
		squadID = issue.AssigneeID
	}
	if kind == "member" {
		user, _ = util.ParseUUID(actor)
	}
	if kind == "agent" && opts.AuthoringTaskID.Valid {
		task, err := h.Queries.GetAgentTask(ctx, opts.AuthoringTaskID)
		if err != nil {
			return squadID, user, err
		}
		if task.IssueID == issue.ID && uuidToString(task.AgentID) == actor {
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
	if squad.ArchivedAt.Valid || squad.LeaderID == agent.ID {
		// A roster entry that cannot be used must never become a direct invocation.
		return squadID, pgtype.UUID{}, nil
	}
	return squadID, user, nil
}

var errSquadBindingConflict = errors.New("conflicting personal bindings")

// Offline is deliberately not a rejection: the normal queue waits for this
// exact runtime. A shared runtime owned by another user is never a substitute.
func (h *Handler) personalSquadAgent(ctx context.Context, source db.Agent, user pgtype.UUID) (db.Agent, bool, error) {
	worker := source
	if source.OwnerID != user {
		copies, err := h.Queries.ListSquadPersonalExecutors(ctx, db.ListSquadPersonalExecutorsParams{OwnerID: user, WorkspaceID: source.WorkspaceID, SourceID: source.ID})
		if err != nil || len(copies) == 0 {
			return db.Agent{}, false, err
		}
		if len(copies) != 1 || copies[0].PermissionMode != "private" {
			return db.Agent{}, false, errSquadBindingConflict
		}
		worker = copies[0]
	}
	if !worker.RuntimeID.Valid {
		return worker, false, nil
	}
	runtime, err := h.Queries.GetAgentRuntimeForWorkspace(ctx, db.GetAgentRuntimeForWorkspaceParams{ID: worker.RuntimeID, WorkspaceID: source.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return worker, false, nil
	}
	return worker, err == nil && runtime.OwnerID == user, err
}

func (h *Handler) squadDefinitionClaimAllowed(ctx context.Context, task db.AgentTaskQueue, agent db.Agent, runtimeOwner pgtype.UUID) bool {
	user := task.OriginatorUserID
	if !user.Valid || user != runtimeOwner || user != agent.OwnerID || task.RuntimeID != agent.RuntimeID {
		return false
	}
	source, ok := h.sharedDefinition(ctx, agent)
	if !ok || source.ID != service.SquadDefinitionSource(task) || !h.canUseSquadDefinition(ctx, source, user) {
		return false
	}
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: task.SquadID, WorkspaceID: agent.WorkspaceID})
	if err != nil || squad.ArchivedAt.Valid || squad.LeaderID == agent.ID {
		return false
	}
	shared, err := h.Queries.HasSquadDefinition(ctx, db.HasSquadDefinitionParams{SquadID: squad.ID, WorkspaceID: agent.WorkspaceID, MemberID: source.ID})
	if err != nil || !shared {
		return false
	}
	current, ok, err := h.personalSquadAgent(ctx, source, user)
	return err == nil && ok && current.ID == agent.ID && current.RuntimeID == task.RuntimeID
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
	body := "Open " + setup.source.Name + " in Agents, bind your own computer and mention the shared definition again."
	if user, err := h.Queries.GetUser(ctx, setup.user); err == nil && strings.HasPrefix(user.Language.String, "zh") {
		title = "请为「" + setup.source.Name + "」绑定自己的电脑"
		body = "打开共享定义，选择自己的电脑。绑定后，请在任务中再次提及该智能体。"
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
