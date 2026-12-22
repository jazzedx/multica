package agentinvoke

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var ErrSquadBindingConflict = errors.New("conflicting personal bindings")

// PersonalSquadAgent resolves a binding after the caller has checked access.
// Offline is deliberately not a rejection: the normal queue waits for this
// exact runtime. A shared runtime owned by another user is never a substitute.
func PersonalSquadAgent(ctx context.Context, q *db.Queries, source db.Agent, user pgtype.UUID) (db.Agent, bool, error) {
	worker := source
	if source.OwnerID != user {
		copies, err := q.ListSquadPersonalExecutors(ctx, db.ListSquadPersonalExecutorsParams{OwnerID: user, WorkspaceID: source.WorkspaceID, SourceID: source.ID})
		if err != nil || len(copies) == 0 {
			return db.Agent{}, false, err
		}
		if len(copies) != 1 || copies[0].PermissionMode != "private" {
			return db.Agent{}, false, ErrSquadBindingConflict
		}
		worker = copies[0]
	}
	if !worker.RuntimeID.Valid {
		return worker, false, nil
	}
	runtime, err := q.GetAgentRuntimeForWorkspace(ctx, db.GetAgentRuntimeForWorkspaceParams{ID: worker.RuntimeID, WorkspaceID: source.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return worker, false, nil
	}
	return worker, err == nil && runtime.OwnerID == user, err
}

// Invocable is Allowed plus the rules for agents that share a definition
// (VTX-137). A definition-sharing source agent and a personal agent bound to a
// shared definition both run only for their own owner; the personal agent
// additionally needs the source grant to still hold. Every gate that decides
// whether a run may be queued, including the recheck when an accepted comment
// is written, uses this so none of them skips the shared-definition rules.
func Invocable(ctx context.Context, q *db.Queries, agent db.Agent, actorType, actorID, originatorUserID, workspaceID string) bool {
	effectiveUser := actorID
	if actorType != "member" {
		effectiveUser = originatorUserID
	}
	if agent.ShareDefinition && (effectiveUser == "" || util.UUIDToString(agent.OwnerID) != effectiveUser) {
		return false
	}
	if agent.DefinitionSourceID.Valid {
		if effectiveUser == "" || effectiveUser != util.UUIDToString(agent.OwnerID) {
			return false
		}
		if !Allowed(ctx, q, agent, actorType, actorID, originatorUserID, workspaceID) {
			return false
		}
		_, ok := SharedDefinition(ctx, q, agent)
		return ok
	}
	return Allowed(ctx, q, agent, actorType, actorID, originatorUserID, workspaceID)
}

// SharedDefinition rechecks the source grants on each use. Only the
// description, instructions and skill IDs may cross the boundary between these
// two agents.
func SharedDefinition(ctx context.Context, q *db.Queries, personal db.Agent) (db.Agent, bool) {
	if !personal.DefinitionSourceID.Valid {
		return personal, true
	}
	source, err := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: personal.DefinitionSourceID, WorkspaceID: personal.WorkspaceID})
	if err != nil || !sharesDefinitionWith(source, personal) {
		return db.Agent{}, false
	}
	m, err := member(ctx, q, util.UUIDToString(personal.OwnerID), util.UUIDToString(source.WorkspaceID))
	if err != nil {
		return db.Agent{}, false
	}
	targets, err := q.ListAgentInvocationTargets(ctx, source.ID)
	if err != nil {
		return db.Agent{}, false
	}
	return source, DefinitionReadable(source, personal, !projectaccess.IsGuestRole(m.Role), targets)
}

// DefinitionReadable is the grant behind SharedDefinition, on rows the caller
// already loaded, so a batch list applies exactly the rule a single read
// does: personal's owner may read source's description, instructions and
// skills. ownerActive is whether that owner is a workspace member who is not
// a guest; sourceTargets are source's invocation targets. Only the source's
// existing allow-list is evaluated, as if it did not share its definition.
func DefinitionReadable(source, personal db.Agent, ownerActive bool, sourceTargets []db.AgentInvocationTarget) bool {
	if !sharesDefinitionWith(source, personal) || !ownerActive {
		return false
	}
	user := util.UUIDToString(personal.OwnerID)
	for _, t := range sourceTargets {
		switch t.TargetType {
		case "workspace":
			return true
		case "member":
			if util.UUIDToString(t.TargetID) == user {
				return true
			}
		}
	}
	return false
}

func sharesDefinitionWith(source, personal db.Agent) bool {
	return personal.DefinitionSourceID == source.ID && source.ShareDefinition && !source.ArchivedAt.Valid && !source.DefinitionSourceID.Valid &&
		personal.OwnerID.Valid && source.OwnerID != personal.OwnerID && source.PermissionMode == "public_to"
}
