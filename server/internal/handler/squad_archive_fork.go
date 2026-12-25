package handler

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// transferSharedSquadIssues hands over the issues of a squad that is being
// archived when its leader is a shared agent. Only the author may run that
// agent, so each issue goes to the copy of the person it is for, and becomes
// unassigned when that person has none. It reports false, having done nothing,
// for every other squad.
//
// It must run in the archive's transaction before the squad is archived. It
// locks only the issue rows, which the upstream transfer writes at this point.
func transferSharedSquadIssues(ctx context.Context, q *db.Queries, squad db.Squad) (bool, error) {
	leader, err := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: squad.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !leader.ShareDefinition) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	issues, err := q.LockSquadIssuesForArchive(ctx, db.LockSquadIssuesForArchiveParams{WorkspaceID: squad.WorkspaceID, SquadID: squad.ID})
	if err != nil {
		return false, err
	}

	type successor struct {
		agent  pgtype.UUID
		hidden projectaccess.Hidden
	}
	people := map[pgtype.UUID]successor{}
	takeover := map[pgtype.UUID][]pgtype.UUID{}
	for _, issue := range issues {
		person, err := agentinvoke.SquadEventPerson(ctx, q, issue, squad.ID)
		if err != nil {
			return false, err
		}
		next, known := people[person]
		if !known && person.Valid {
			if next.agent, err = leaderSuccessor(ctx, q, squad, leader, person); err != nil {
				return false, err
			}
			if next.agent.Valid {
				if next.hidden, err = projectaccess.ForPrincipals(ctx, q, squad.WorkspaceID, person); err != nil {
					return false, err
				}
			}
			people[person] = next
		}
		agent := next.agent
		if agent.Valid && !next.hidden.CanSeeProject(issue.ProjectID) {
			agent = pgtype.UUID{}
		}
		takeover[agent] = append(takeover[agent], issue.ID)
	}
	for agent, ids := range takeover {
		if err := q.HandOverSquadIssues(ctx, db.HandOverSquadIssuesParams{AgentID: agent, IssueIds: ids, SquadID: squad.ID}); err != nil {
			return false, err
		}
	}
	return true, nil
}

// leaderSuccessor is the agent that takes over a person's issues, or an invalid
// id when there is none.
func leaderSuccessor(ctx context.Context, q *db.Queries, squad db.Squad, leader db.Agent, person pgtype.UUID) (pgtype.UUID, error) {
	executor, err := agentinvoke.ResolveExecutor(ctx, q, agentinvoke.ExecutorRequest{
		WorkspaceID: squad.WorkspaceID, Target: leader, Squad: &squad, Person: person,
	})
	// Outside a squad the author may run the original on any computer.
	if errors.Is(err, agentinvoke.ErrSetupRequired) && person == leader.OwnerID {
		return leader.ID, nil
	}
	if agentinvoke.Refused(err) {
		return pgtype.UUID{}, nil
	}
	return executor.Agent.ID, err
}
