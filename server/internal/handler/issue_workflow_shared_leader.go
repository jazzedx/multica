package handler

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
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
	if !source.ShareDefinition || source.OwnerID == requester {
		return pgtype.UUID{}, nil
	}
	actorType, actorID := h.resolveActor(r, requestUserID(r), uuidToString(issue.WorkspaceID))
	// A stored requester selects a copy but does not authorize its invocation.
	// An agent must be acting in a live run on this very issue.
	if actorType == "agent" && (run == nil || run.IssueID != issue.ID || uuidToString(run.AgentID) != actorID ||
		run.Status != "running" || run.OriginatorUserID != requester) {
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
	return worker.ID, nil
}

func (h *Handler) sharedLeaderExecutor(ctx context.Context, source db.Agent, requester pgtype.UUID, invoker string) (db.Agent, error) {
	if !requester.Valid || uuidToString(requester) != invoker || !h.canUseSquadDefinition(ctx, source, requester) {
		return db.Agent{}, errWorkflowSquadAccess
	}
	worker, bound, err := h.personalSquadAgent(ctx, source, requester)
	if err != nil && !errors.Is(err, errSquadBindingConflict) {
		return db.Agent{}, err
	}
	if !bound || worker.DefinitionSourceID != source.ID {
		return db.Agent{}, errWorkflowSquadSetup
	}
	return worker, nil
}
