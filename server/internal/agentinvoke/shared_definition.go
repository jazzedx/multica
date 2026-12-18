package agentinvoke

import (
	"context"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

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
	if err != nil || !source.ShareDefinition || source.ArchivedAt.Valid || source.DefinitionSourceID.Valid || !personal.OwnerID.Valid || source.OwnerID == personal.OwnerID || source.PermissionMode != "public_to" {
		return db.Agent{}, false
	}
	// Evaluate the existing allow-list for reading the definition only.
	grant := source
	grant.ShareDefinition = false
	user := util.UUIDToString(personal.OwnerID)
	return source, Invocable(ctx, q, grant, "member", user, "", util.UUIDToString(source.WorkspaceID))
}
