package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// quickCreateFeedbackLink records the feedback an agent quick-create task
// linked to its issue, so the change can be announced after commit.
type quickCreateFeedbackLink struct {
	Linked              bool
	FeedbackWorkspaceID pgtype.UUID
	SourceWorkspaceID   pgtype.UUID
}

// linkQuickCreateFeedback attaches the issue produced by an agent
// quick-create task to the experience feedback that started the handover.
// The handler validated the link when the task was enqueued; the task runs
// asynchronously, so the feedback may have been linked or moved on since.
// A missing, already linked or no-longer-handoverable feedback is skipped
// rather than failing issue creation.
func linkQuickCreateFeedback(ctx context.Context, qtx *db.Queries, workspaceID pgtype.UUID, feedbackRef string, issue db.Issue, requesterID pgtype.UUID) (quickCreateFeedbackLink, error) {
	feedbackID, err := util.ParseUUID(feedbackRef)
	if err != nil {
		return quickCreateFeedbackLink{}, nil
	}
	row, err := qtx.LockFeedbackLinks(ctx, db.LockFeedbackLinksParams{WorkspaceID: workspaceID, ID: feedbackID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return quickCreateFeedbackLink{}, nil
		}
		return quickCreateFeedbackLink{}, fmt.Errorf("lock feedback: %w", err)
	}
	if row.LinkedIssueID.Valid || (row.Status != "accepted" && row.Status != "in_progress") {
		return quickCreateFeedbackLink{}, nil
	}
	additional := make([]pgtype.UUID, 0, len(row.AdditionalIssueIds))
	for _, id := range row.AdditionalIssueIds {
		if id.Valid && id != issue.ID {
			additional = append(additional, id)
		}
	}
	updated, err := qtx.SetFeedbackLinks(ctx, db.SetFeedbackLinksParams{
		WorkspaceID:        row.WorkspaceID,
		ID:                 row.ID,
		LinkedIssueID:      issue.ID,
		AdditionalIssueIds: additional,
	})
	if err != nil {
		return quickCreateFeedbackLink{}, fmt.Errorf("set feedback links: %w", err)
	}
	payload, _ := json.Marshal(map[string]any{
		"action":        "link_issue",
		"issue_id":      util.UUIDToString(issue.ID),
		"from_issue_id": "",
	})
	statusEvent := row.Status != updated.Status
	if _, err := qtx.CreateExperienceFeedbackEvent(ctx, db.CreateExperienceFeedbackEventParams{
		WorkspaceID: row.WorkspaceID,
		FeedbackID:  row.ID,
		Kind:        "status_change",
		ActorType:   "member",
		ActorID:     requesterID,
		FromStatus:  pgtype.Text{String: row.Status, Valid: statusEvent},
		ToStatus:    pgtype.Text{String: updated.Status, Valid: statusEvent},
		Payload:     payload,
	}); err != nil {
		return quickCreateFeedbackLink{}, fmt.Errorf("create feedback event: %w", err)
	}
	return quickCreateFeedbackLink{
		Linked:              true,
		FeedbackWorkspaceID: row.WorkspaceID,
		SourceWorkspaceID:   row.SourceWorkspaceID,
	}, nil
}

// publishQuickCreateFeedbackLinked notifies the storage workspace and any
// source workspace that the feedback's linked issue changed.
func (s *IssueService) publishQuickCreateFeedbackLinked(link quickCreateFeedbackLink) {
	if s.Bus == nil {
		return
	}
	sent := map[string]bool{}
	for _, ws := range []pgtype.UUID{link.FeedbackWorkspaceID, link.SourceWorkspaceID} {
		id := util.UUIDToString(ws)
		if id == "" || sent[id] {
			continue
		}
		sent[id] = true
		s.Bus.Publish(events.Event{
			Type:        protocol.EventFeedbackChanged,
			WorkspaceID: id,
			ActorType:   "system",
			Payload:     map[string]any{},
		})
	}
}
