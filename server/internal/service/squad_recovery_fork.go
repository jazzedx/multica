package service

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// anyLeadsSquad reports whether one of the agents is the squad's leader or a
// personal copy of it.
func anyLeadsSquad(ctx context.Context, q *db.Queries, squad db.Squad, agentIDs ...pgtype.UUID) (bool, error) {
	for _, id := range agentIDs {
		if id == squad.LeaderID {
			return true, nil
		}
	}
	for _, id := range agentIDs {
		agent, err := q.GetAgent(ctx, id)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return false, err
		}
		if agentinvoke.IsLeaderOrCopy(squad, agent) {
			return true, nil
		}
	}
	return false, nil
}

const (
	// The person the failed run was for may use the squad's shared leader but
	// has no single copy of it on their own computer.
	delegatedRecoveryLeaderSetup delegatedRecoveryStop = "leader_setup_required"
	// The squad's shared leader is not, or no longer, available to that person,
	// or the failed run was for nobody.
	delegatedRecoveryLeaderUnavailable delegatedRecoveryStop = "leader_unavailable"
)

// recoveryExecutor resolves who recovers a failed delegated run, and which
// shared definition that run carries. A direct-handoff squad recovers to its
// leader, which for a shared leader is the copy of the person the failed run
// was for. When that person has none to run it, stop says why and the returned
// agent is the leader, to name it by. In a squad led by somebody's personal copy
// nobody but its owner can be led: the returned agent is then empty, and the
// caller drops it like any unusable coordinator.
func recoveryExecutor(ctx context.Context, q *db.Queries, coordinator db.Agent, leaderSquad *db.Squad, failed, source db.AgentTaskQueue) (agent db.Agent, definitionID pgtype.UUID, stop delegatedRecoveryStop, err error) {
	person, _ := delegatedFailureRecoveryAttribution(&delegatedFailureRecoveryTarget{failed: failed, source: source})
	if leaderSquad == nil {
		stop, err := coordinatingLeaderStop(ctx, q, coordinator, source, person)
		return coordinator, SquadDefinitionSource(source), stop, err
	}
	executor, err := agentinvoke.ResolveExecutor(ctx, q, agentinvoke.ExecutorRequest{
		WorkspaceID: leaderSquad.WorkspaceID, Target: coordinator, Squad: leaderSquad, Person: person,
	})
	switch {
	case coordinator.DefinitionSourceID.Valid && agentinvoke.Refused(err):
		return db.Agent{}, pgtype.UUID{}, "", nil
	case errors.Is(err, agentinvoke.ErrSetupRequired), errors.Is(err, agentinvoke.ErrBindingConflict):
		return coordinator, pgtype.UUID{}, delegatedRecoveryLeaderSetup, nil
	case agentinvoke.Refused(err):
		return coordinator, pgtype.UUID{}, delegatedRecoveryLeaderUnavailable, nil
	}
	return executor.Agent, executor.DefinitionID, "", err
}

// coordinatingLeaderStop ends the recovery to a leader whose sharing has ended
// for the person: neither their copy nor the author's agent runs for them. Every
// other coordinator is judged as before.
func coordinatingLeaderStop(ctx context.Context, q *db.Queries, coordinator db.Agent, source db.AgentTaskQueue, person pgtype.UUID) (delegatedRecoveryStop, error) {
	if !source.IsLeaderTask || !source.SquadID.Valid {
		return "", nil
	}
	squad, err := q.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: source.SquadID, WorkspaceID: coordinator.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	leadsAsCopy := coordinator.ID == squad.LeaderID && coordinator.DefinitionSourceID.Valid
	if squad.ArchivedAt.Valid || leadsAsCopy || !agentinvoke.IsLeaderOrCopy(squad, coordinator) {
		return "", nil
	}
	_, err = agentinvoke.ResolveExecutor(ctx, q, agentinvoke.ExecutorRequest{
		WorkspaceID: squad.WorkspaceID, Target: coordinator, Squad: &squad, Person: person,
	})
	if errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
		return delegatedRecoveryLeaderUnavailable, nil
	}
	if agentinvoke.Refused(err) {
		return "", nil
	}
	return "", err
}

// formatFailureWithoutLeader is the recovery signal of a failure that wakes
// nobody. The stop explanation that follows says why.
func formatFailureWithoutLeader(failedName, issueIdent string) string {
	switch {
	case failedName != "" && issueIdent != "":
		return fmt.Sprintf("%s's run on %s failed, and no agent was notified to resume.", failedName, issueIdent)
	case failedName != "":
		return fmt.Sprintf("%s's delegated run failed, and no agent was notified to resume.", failedName)
	}
	return "A delegated run failed, and no agent was notified to resume."
}

func formatRecoveryLeaderStop(stop delegatedRecoveryStop, leader, subject string) string {
	if stop == delegatedRecoveryLeaderSetup {
		return fmt.Sprintf(
			"Automatic recovery stopped after %s failed: the person the work is for has no single personal copy of the shared agent %s on their own computer to lead the squad. After choosing a computer for it, mention the squad in a comment to continue, or choose another agent.",
			subject, leader,
		)
	}
	return fmt.Sprintf(
		"Automatic recovery stopped after %s failed: the shared agent %s, which leads the squad, is not available to the person the work is for. Ask its author, or choose another agent.",
		subject, leader,
	)
}
