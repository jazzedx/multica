package service

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/attribution"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// isScheduledMonitorTask reports whether parent is a run of a scheduled monitor
// (an autopilot patrol task not bound to an issue) that acts as the autopilot
// trigger's owner rather than as the issue's requester.
func isScheduledMonitorTask(parent db.AgentTaskQueue) bool {
	return parent.AutopilotRunID.Valid &&
		!parent.IssueID.Valid &&
		parent.OriginatorSource.String == string(attribution.SourceTriggerOwner)
}

// applyScheduledMonitorComment adjusts the inherited lineage when an
// agent-authored comment comes from a scheduled monitor resuming an existing
// squad issue. The monitor runs as the autopilot trigger's owner, so copying its
// originator would credit the patrol owner for the member's request. Instead the
// issue creator is credited as accountable without lending either person's
// authority to the run: originator stays NULL and accountable becomes the
// creator.
//
// It returns false when the comment cannot be trusted as the monitor's own
// comment (the issue is unreadable, the source task is not the comment author,
// or the comment was deleted / written through a plugin); callers then fail
// closed to unattributed.
//
// Both the legacy trigger-comment path (attributionFromComment) and the
// accepted-comment delivery path (attributionForAcceptedComment) call this so a
// monitor handoff resolves the same way regardless of which path enqueued it.
func (s *TaskService) applyScheduledMonitorComment(ctx context.Context, facts *attribution.CommentFacts, parent db.AgentTaskQueue, issueID, workspaceID, authorID pgtype.UUID, deleted, viaPlugin bool) bool {
	if !isScheduledMonitorTask(parent) {
		return true
	}
	issue, err := s.Queries.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{ID: issueID, WorkspaceID: workspaceID})
	if err != nil || parent.AgentID != authorID || deleted || viaPlugin {
		return false
	}
	if issue.AssigneeType.String == "squad" && issue.CreatorType == "member" {
		facts.ParentOriginator = pgtype.UUID{}
		facts.ParentAccountable = issue.CreatorID
	}
	return true
}
