package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type workflowLeaderError struct {
	status        int
	code, message string
}

func (e *workflowLeaderError) Error() string { return e.message }

var (
	errWorkflowAgentAccess  = &workflowLeaderError{http.StatusForbidden, "workflow_agent_forbidden", "the requester must have permission to run this shared agent"}
	errWorkflowAgentSetup   = &workflowLeaderError{http.StatusConflict, "workflow_agent_setup", "choose your computer for this shared agent and keep one active personal copy"}
	errWorkflowAgentOffline = &workflowLeaderError{http.StatusConflict, "workflow_agent_offline", "connect the computer bound to your copy of the shared agent and try again"}
	errWorkflowSquadAccess  = &workflowLeaderError{http.StatusForbidden, "workflow_squad_forbidden", "you do not have permission to assign work to this squad"}
	errWorkflowSquadSetup   = &workflowLeaderError{http.StatusConflict, "workflow_squad_setup", "choose your computer for the shared squad leader and keep one active personal copy"}
	errWorkflowSquadOffline = &workflowLeaderError{http.StatusConflict, "workflow_squad_offline", "connect the computer bound to your copy of the squad leader and try again"}
)

// A retired handler leaves the issue with its previous assignee.
func (h *Handler) workflowSquadLeader(ctx context.Context, ws, squadID pgtype.UUID) (db.Agent, error) {
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: squadID, WorkspaceID: ws})
	if errors.Is(err, pgx.ErrNoRows) || squad.ArchivedAt.Valid {
		return db.Agent{}, nil
	}
	if err != nil {
		return db.Agent{}, err
	}
	leader, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: ws})
	if errors.Is(err, pgx.ErrNoRows) || leader.ArchivedAt.Valid {
		return db.Agent{}, nil
	}
	return leader, err
}

// A shared definition permits using the requester's own copy, never running
// the author's agent. A workflow names the squad, so leave its assignee intact.
func (h *Handler) workflowLeaderCopy(r *http.Request, issue db.Issue, source db.Agent, run *db.AgentTaskQueue) (pgtype.UUID, error) {
	ctx := r.Context()
	requester := workflowRequester(issue)
	if !source.ShareDefinition {
		return pgtype.UUID{}, nil
	}
	actorType, actorID := h.resolveActor(r, requestUserID(r), uuidToString(issue.WorkspaceID))
	// A stored requester selects a copy but cannot authorize invocation.
	if actorType == "agent" {
		if !issue.ID.Valid && issue.OriginID.Valid && uuidToString(issue.OriginID) == r.Header.Get("X-Task-ID") {
			origin, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: issue.OriginID, WorkspaceID: issue.WorkspaceID})
			if err != nil || origin.AgentID != issue.CreatorID {
				return pgtype.UUID{}, errWorkflowSquadAccess
			}
			run, requester = &origin, origin.OriginatorUserID
		} else if run == nil || run.IssueID != issue.ID {
			return pgtype.UUID{}, errWorkflowSquadAccess
		}
		if uuidToString(run.AgentID) != actorID || run.Status != "running" || run.OriginatorUserID != requester {
			return pgtype.UUID{}, errWorkflowSquadAccess
		}
	} else if isMachineCredentialActor(r) || !h.requestIsUser(r, requester) {
		return pgtype.UUID{}, errWorkflowSquadAccess
	}
	worker, err := h.sharedLeaderExecutor(ctx, source, requester, h.invokeOriginatorFromRequest(r, actorType, actorID))
	if err != nil {
		return pgtype.UUID{}, err
	}
	verdict, err := service.AgentReadiness(ctx, h.runtimeLookup(obsmetrics.RuntimeLookupSourceIssue), worker)
	if err != nil {
		return pgtype.UUID{}, err
	}
	if !verdict.Ready() {
		return pgtype.UUID{}, errWorkflowSquadOffline
	}
	if worker.ID == source.ID {
		return pgtype.UUID{}, nil
	}
	return worker.ID, nil
}

func (h *Handler) squadExecutorID(r *http.Request, squad db.Squad) (pgtype.UUID, bool) {
	source, err := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: squad.WorkspaceID})
	if err != nil {
		return pgtype.UUID{}, false
	}
	leader, err := h.directSquadLeader(r, source)
	return leader.ID, err == nil
}

// Resolve a direct assignment from the authenticated actor. This must not
// infer a user from an issue creator, the squad owner or the leader's owner.
func (h *Handler) directSquadLeader(r *http.Request, source db.Agent) (db.Agent, error) {
	kind, actor := h.resolveActor(r, requestUserID(r), uuidToString(source.WorkspaceID))
	user := h.invokeOriginatorFromRequest(r, kind, actor)
	requester := parseUUIDOrInvalid(user)
	if !source.ShareDefinition {
		return h.ordinarySquadLeader(r.Context(), source, requester)
	}
	if kind == "member" && (isMachineCredentialActor(r) || !h.requestIsUser(r, requester)) {
		return db.Agent{}, errWorkflowSquadAccess
	}
	return h.sharedLeaderExecutor(r.Context(), source, requester, user)
}

func (h *Handler) sharedLeaderExecutor(ctx context.Context, source db.Agent, requester pgtype.UUID, invoker string) (db.Agent, error) {
	if !source.ShareDefinition || !requester.Valid || uuidToString(requester) != invoker {
		return db.Agent{}, errWorkflowSquadAccess
	}
	executor, err := agentinvoke.ResolveExecutor(ctx, h.Queries, agentinvoke.ExecutorRequest{WorkspaceID: source.WorkspaceID, Target: source, Person: requester})
	switch {
	case errors.Is(err, agentinvoke.ErrNotAllowed):
		return db.Agent{}, errWorkflowSquadAccess
	case errors.Is(err, agentinvoke.ErrDefinitionUnavailable):
		return db.Agent{}, fmt.Errorf("%w: %w", errWorkflowSquadAccess, err)
	case errors.Is(err, agentinvoke.ErrSetupRequired), errors.Is(err, agentinvoke.ErrBindingConflict):
		return db.Agent{}, errWorkflowSquadSetup
	}
	return executor.Agent, err
}
