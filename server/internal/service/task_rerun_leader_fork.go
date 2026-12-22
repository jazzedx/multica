package service

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// RerunLeaderResolver turns a shared squad leader into the agent that runs it
// for the caller of a rerun.
type RerunLeaderResolver func(source db.Agent) (db.Agent, error)

// rerunLeader is the agent a rerun of a squad's issue targets. It runs before
// anything is cancelled, so a refusal changes nothing.
func (s *TaskService) rerunLeader(ctx context.Context, issue db.Issue, squad db.Squad, actorUserID pgtype.UUID, resolve []RerunLeaderResolver) (pgtype.UUID, error) {
	if len(resolve) == 0 {
		return squad.LeaderID, nil
	}
	leader, err := s.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: squad.LeaderID, WorkspaceID: squad.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !leader.ShareDefinition) {
		return squad.LeaderID, nil
	}
	if err != nil {
		return pgtype.UUID{}, err
	}
	if leader, err = resolve[0](leader); err != nil {
		return pgtype.UUID{}, err
	}
	// Without a member behind the request the run is recorded for the issue's
	// own originator. The claim refuses a copy that belongs to anybody else.
	if !actorUserID.Valid && s.OriginatorForIssueTask(ctx, issue, pgtype.UUID{}) != leader.OwnerID {
		return pgtype.UUID{}, ErrRerunInvokeNotAllowed
	}
	return leader.ID, nil
}
