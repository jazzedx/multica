package service

import (
	"context"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// leaderNeedsPerson reports whether the agent that leads for a squad depends on
// who the run is for. A handoff into a workflow step has already chosen the copy
// of a shared leader.
func leaderNeedsPerson(leader db.Agent, handoff bool) bool {
	return !leader.DefinitionSourceID.Valid && !(leader.ShareDefinition && handoff)
}

// ordinaryCreatedLeader is the leader of a new issue's squad when that leader is
// not shared. The person is the one the run will be recorded for.
func (s *IssueService) ordinaryCreatedLeader(ctx context.Context, issue db.Issue, squad db.Squad, leader db.Agent) (db.Agent, bool) {
	if leader.DefinitionSourceID.Valid {
		return leader, true
	}
	executor, err := agentinvoke.ResolveExecutor(ctx, s.Queries, agentinvoke.ExecutorRequest{
		WorkspaceID: issue.WorkspaceID, Target: leader, Squad: &squad, Person: s.TaskService.OriginatorForIssueTask(ctx, issue, pgtype.UUID{}),
	})
	return executor.Agent, err == nil
}

// sharedLeaderIsForAuthor guards WillEnqueueRun against a caller that supplied
// no ResolveSharedLeader for a squad led by a shared agent. The author's agent
// runs only for its author, so such a run is kept when it is theirs and
// declined otherwise; the enqueue would refuse it anyway, but without saying
// that the caller is at fault. The person is the one the enqueue would record
// for a caller without a member behind it.
func (s *IssueService) sharedLeaderIsForAuthor(ctx context.Context, issue db.Issue, leader db.Agent) bool {
	person := s.TaskService.OriginatorForIssueTask(ctx, issue, pgtype.UUID{})
	if person.Valid && person == leader.OwnerID {
		return true
	}
	slog.WarnContext(ctx, "run declined: the caller did not resolve a shared squad leader to a personal copy",
		"issue_id", util.UUIDToString(issue.ID),
		"squad_id", util.UUIDToString(issue.AssigneeID),
		"leader_id", util.UUIDToString(leader.ID),
		"person_id", util.UUIDToString(person))
	return false
}
