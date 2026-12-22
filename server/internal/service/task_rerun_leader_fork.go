package service

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// RerunLeaderResolver turns a squad's leader into the agent that runs it for the
// caller of a rerun.
type RerunLeaderResolver func(source db.Agent) (db.Agent, error)

// rerunLeader is the agent a rerun of a squad's issue targets. It runs before
// anything is cancelled, so a refusal changes nothing.
func (s *TaskService) rerunLeader(ctx context.Context, issue db.Issue, squad db.Squad, actorUserID pgtype.UUID, resolve []RerunLeaderResolver) (pgtype.UUID, error) {
	if len(resolve) == 0 {
		return squad.LeaderID, nil
	}
	leader, err := s.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: squad.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return squad.LeaderID, nil
	}
	if err != nil {
		return pgtype.UUID{}, err
	}
	shared := leader.ShareDefinition
	if leader, err = resolve[0](leader); err != nil {
		return pgtype.UUID{}, err
	}
	if !shared {
		return leader.ID, nil
	}
	// Without a member behind the request the run is recorded for the issue's
	// own originator. The claim refuses a copy that belongs to anybody else.
	if !actorUserID.Valid && s.OriginatorForIssueTask(ctx, issue, pgtype.UUID{}) != leader.OwnerID {
		return pgtype.UUID{}, ErrRerunInvokeNotAllowed
	}
	return leader.ID, nil
}

// checkNamedLeaderRerun refuses to repeat a run of a squad's leader, or of a
// copy of it, for a caller who lost that leader when it stopped being shared,
// whether or not it still leads the squad. It asks the resolver a rerun without
// a named run asks. The named run keeps its agent, so every other answer is left
// to the caller's invoke gate, as is a leader that is still shared and one that
// is itself somebody's personal copy.
func (s *TaskService) checkNamedLeaderRerun(ctx context.Context, issue db.Issue, source db.AgentTaskQueue, resolve []RerunLeaderResolver) error {
	if len(resolve) == 0 || !source.IsLeaderTask || !source.SquadID.Valid {
		return nil
	}
	squad, err := s.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: source.SquadID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return ignoreNoRows(err)
	}
	leader, err := s.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: source.AgentID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return ignoreNoRows(err)
	}
	if leader.DefinitionSourceID.Valid && leader.ID != squad.LeaderID {
		leader, err = s.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: leader.DefinitionSourceID, WorkspaceID: issue.WorkspaceID})
		if err != nil {
			return ignoreNoRows(err)
		}
	}
	if !leader.ShareDefinition {
		_, err = resolve[0](leader)
	}
	return err
}

func ignoreNoRows(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	return err
}
