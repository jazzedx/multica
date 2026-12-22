package service

import (
	"context"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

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
