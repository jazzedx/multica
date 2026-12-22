package handler

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// rerunLeaderResolver answers which agent leads a squad for the caller of a
// rerun: their copy of a shared leader, or an ordinary leader itself. A caller
// whose copy stopped working because the shared leader is no longer available to
// them is told so; one who never had a copy is not allowed.
func (h *Handler) rerunLeaderResolver(r *http.Request) service.RerunLeaderResolver {
	return func(source db.Agent) (db.Agent, error) {
		leader, err := h.directSquadLeader(r, source)
		if !errors.Is(err, errWorkflowSquadAccess) {
			return leader, err
		}
		if errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
			kind, actor := h.resolveActor(r, requestUserID(r), uuidToString(source.WorkspaceID))
			person := parseUUIDOrInvalid(h.invokeOriginatorFromRequest(r, kind, actor))
			used, lookupErr := h.Queries.HasDefinitionCopy(r.Context(), db.HasDefinitionCopyParams{WorkspaceID: source.WorkspaceID, OwnerID: person, SourceID: source.ID})
			if lookupErr != nil {
				return db.Agent{}, lookupErr
			}
			if used {
				return db.Agent{}, agentinvoke.ErrDefinitionUnavailable
			}
		}
		return db.Agent{}, service.ErrRerunInvokeNotAllowed
	}
}

// rerunRefusalReason is the reason for a rerun the invoke gate refused. When the
// named run filled a squad role on the caller's own personal copy and the shared
// agent behind it is not available to them, that is the reason. A copy that a
// squad names as its leader is an ordinary leader and keeps the ordinary reason.
func (h *Handler) rerunRefusalReason(ctx context.Context, issue db.Issue, sourceTaskID pgtype.UUID, person string) DispatchReasonCode {
	if !sourceTaskID.Valid {
		return ReasonInvocationNotAllowed
	}
	run, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: sourceTaskID, WorkspaceID: issue.WorkspaceID})
	if err != nil || !run.SquadID.Valid {
		return ReasonInvocationNotAllowed
	}
	agent, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: run.AgentID, WorkspaceID: issue.WorkspaceID})
	if err != nil || !agent.DefinitionSourceID.Valid || uuidToString(agent.OwnerID) != person {
		return ReasonInvocationNotAllowed
	}
	if run.IsLeaderTask {
		squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: run.SquadID, WorkspaceID: issue.WorkspaceID})
		if err != nil || squad.LeaderID == agent.ID {
			return ReasonInvocationNotAllowed
		}
	}
	_, err = agentinvoke.ResolveExecutor(ctx, h.Queries, agentinvoke.ExecutorRequest{WorkspaceID: issue.WorkspaceID, Target: agent, Person: agent.OwnerID})
	if errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
		return ReasonSharedAgentUnavailable
	}
	return ReasonInvocationNotAllowed
}
